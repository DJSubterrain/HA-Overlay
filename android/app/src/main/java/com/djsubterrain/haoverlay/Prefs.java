package com.djsubterrain.haoverlay;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONException;

import java.util.ArrayList;
import java.util.List;

/** Everything the app keeps, in one private file on the phone. */
final class Prefs {
    private Prefs() { }

    static final String K_URL = "ha_url";
    static final String K_REMOTE = "ha_url_remote";
    static final String K_TOKEN = "ha_token";
    static final String K_GOOD = "ha_good_base";           // the address that answered last
    static final String K_OVERLAY_CONTROLS = "overlay_controls";   // quick controls imported from the desktop app

    static final int TINT_LIGHT = 0;                        // clear glass: white tint
    static final int TINT_SMOKE = 1;                        // smoked glass: dark tint

    // a button's look (Android 12 and later; older phones always show glass)
    static final int THEME_GLASS = 0;                       // clear glass
    static final int THEME_SMOKE = 1;                       // smoked glass
    static final int THEME_YOU = 2;                         // Material You: the wallpaper's colours
    static final int THEME_LIGHT = 3;                       // frosted white
    static final int THEME_DARK = 4;                        // near black

    static SharedPreferences get(Context c) {
        return c.getApplicationContext().getSharedPreferences("hao", Context.MODE_PRIVATE);
    }

    static String url(Context c) {
        return clean(get(c).getString(K_URL, ""));
    }

    static String remote(Context c) {
        return clean(get(c).getString(K_REMOTE, ""));
    }

    static String token(Context c) {
        return get(c).getString(K_TOKEN, "").trim();
    }

    static boolean ready(Context c) {
        return (!url(c).isEmpty() || !remote(c).isEmpty()) && !token(c).isEmpty();
    }

    static String clean(String u) {
        u = u == null ? "" : u.trim();
        while (u.endsWith("/")) {
            u = u.substring(0, u.length() - 1);
        }
        if (!u.isEmpty() && !u.startsWith("http://") && !u.startsWith("https://")) {
            u = "http://" + u;
        }
        return u;
    }

    // ------------------------------------------------------------ one widget

    static final class Widget {
        final List<String> ids = new ArrayList<>();
        final List<String> names = new ArrayList<>();
        int cols;                // 0 = all in one row (up to 4 a row)
        int tint = TINT_LIGHT;
        int opacity = 30;        // % strength of the glass tint
        boolean square = true;   // square keys (Android 12 and later), else they fill the widget
        int theme = THEME_GLASS;
    }

    static Widget widget(Context c, int id) {
        SharedPreferences p = get(c);
        Widget w = new Widget();
        try {
            JSONArray a = new JSONArray(p.getString("w" + id + "_ids", "[]"));
            JSONArray n = new JSONArray(p.getString("w" + id + "_names", "[]"));
            for (int i = 0; i < a.length(); i++) {
                w.ids.add(a.getString(i));
                w.names.add(i < n.length() ? n.optString(i, "") : "");
            }
        } catch (JSONException ignored) {
            // an empty widget asks to be set up
        }
        w.cols = p.getInt("w" + id + "_cols", 0);
        w.tint = p.getInt("w" + id + "_tint", TINT_LIGHT);
        w.opacity = p.getInt("w" + id + "_opacity", 30);
        w.square = p.getBoolean("w" + id + "_square", true);
        // buttons set up before themes keep their glass: smoked if they had the dark tint
        w.theme = p.getInt("w" + id + "_theme", w.tint == TINT_SMOKE ? THEME_SMOKE : THEME_GLASS);
        return w;
    }

    static void saveWidget(Context c, int id, Widget w) {
        JSONArray a = new JSONArray();
        JSONArray n = new JSONArray();
        for (int i = 0; i < w.ids.size(); i++) {
            a.put(w.ids.get(i));
            n.put(i < w.names.size() ? w.names.get(i) : "");
        }
        get(c).edit()
                .putString("w" + id + "_ids", a.toString())
                .putString("w" + id + "_names", n.toString())
                .putInt("w" + id + "_cols", w.cols)
                .putInt("w" + id + "_tint", w.tint)
                .putInt("w" + id + "_opacity", w.opacity)
                .putBoolean("w" + id + "_square", w.square)
                .putInt("w" + id + "_theme", w.theme)
                .commit();                       // written at once: a widget's setup must survive the app being closed straight after
        log(c, "saved widget " + id + ": " + w.ids.size() + " lights");
    }

    static void deleteWidget(Context c, int id) {
        log(c, "Android removed widget " + id);
        get(c).edit().remove("w" + id + "_ids").remove("w" + id + "_names").remove("w" + id + "_cols")
                .remove("w" + id + "_tint").remove("w" + id + "_opacity").remove("w" + id + "_square").remove("w" + id + "_theme").apply();
    }

    /** The widget numbers that have a saved setup. */
    static List<Integer> configuredIds(Context c) {
        List<Integer> out = new ArrayList<>();
        for (String k : get(c).getAll().keySet()) {
            if (k.startsWith("w") && k.endsWith("_ids")) {
                try {
                    out.add(Integer.parseInt(k.substring(1, k.length() - 4)));
                } catch (NumberFormatException ignored) {
                    // not one of ours
                }
            }
        }
        return out;
    }

    /**
     * A widget with no setup, while a setup is saved under a number that no widget on the home screen has (the launcher
     * gave the widget a new number): the widget takes that setup over. Returns true if it did.
     */
    static boolean adoptOrphan(Context c, int id, int[] live) {
        List<Integer> orphans = new ArrayList<>();
        for (int other : configuredIds(c)) {
            boolean alive = false;
            for (int l : live) {
                alive |= l == other;
            }
            if (!alive && widget(c, other).ids.size() > 0) {
                orphans.add(other);
            }
        }
        if (orphans.size() != 1) {
            log(c, "widget " + id + " has no setup; saved setups: " + configuredIds(c) + ", on screen: " + java.util.Arrays.toString(live));
            return false;
        }
        int from = orphans.get(0);
        saveWidget(c, id, widget(c, from));
        get(c).edit().remove("w" + from + "_ids").remove("w" + from + "_names").remove("w" + from + "_cols")
                .remove("w" + from + "_tint").remove("w" + from + "_opacity").remove("w" + from + "_square").remove("w" + from + "_theme").commit();
        log(c, "widget " + id + " took over the setup saved for widget " + from);
        return true;
    }

    // ------------------------------------------------------------ a short log, shown in the app

    static synchronized void log(Context c, String line) {
        String t = new java.text.SimpleDateFormat("dd/MM HH:mm:ss", java.util.Locale.UK).format(new java.util.Date());
        String all = get(c).getString("log", "");
        all = t + "  " + line + "\n" + all;
        if (all.length() > 6000) {
            all = all.substring(0, 6000);
        }
        get(c).edit().putString("log", all).apply();      // written in the background: never holds up a tap
    }

    static String log(Context c) {
        return get(c).getString("log", "");
    }

    // ------------------------------------------------------------ last known states

    static String state(Context c, String entity) {
        return get(c).getString("s_" + entity, null);
    }

    static String friendly(Context c, String entity) {
        return get(c).getString("f_" + entity, null);
    }

    static void putState(Context c, String entity, String state, String friendly) {
        SharedPreferences.Editor e = get(c).edit().putString("s_" + entity, state);
        if (friendly != null) {
            e.putString("f_" + entity, friendly);
        }
        e.apply();
    }
}
