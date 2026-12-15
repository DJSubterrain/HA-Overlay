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
                .apply();
    }

    static void deleteWidget(Context c, int id) {
        get(c).edit().remove("w" + id + "_ids").remove("w" + id + "_names").remove("w" + id + "_cols")
                .remove("w" + id + "_tint").remove("w" + id + "_opacity").remove("w" + id + "_square").apply();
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
