package com.djsubterrain.haoverlay;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;

/**
 * Home Assistant's REST API. Tries the address that answered last, then the other one (home address, then the
 * remote one such as Home Assistant Cloud), so the widgets keep working away from home. Never call on the main thread.
 */
final class Ha {
    private Ha() { }

    /** The kinds of entity the glass buttons can switch. */
    static final List<String> SWITCHABLE = Arrays.asList("light", "switch", "fan", "input_boolean");

    static final class HaException extends IOException {
        final int code;

        HaException(int code, String msg) {
            super(msg);
            this.code = code;
        }
    }

    private static List<String> order(Context c) {
        List<String> out = new ArrayList<>();
        String good = Prefs.get(c).getString(Prefs.K_GOOD, "");
        String a = Prefs.url(c);
        String b = Prefs.remote(c);
        if (!good.isEmpty() && (good.equals(a) || good.equals(b))) {
            out.add(good);
        }
        for (String u : new String[]{a, b}) {
            if (!u.isEmpty() && !out.contains(u)) {
                out.add(u);
            }
        }
        return out;
    }

    static String request(Context c, String method, String path, String body) throws IOException {
        String token = Prefs.token(c);
        List<String> bases = order(c);
        if (bases.isEmpty() || token.isEmpty()) {
            throw new IOException("Set your Home Assistant address and token in the HA Overlay app first.");
        }
        IOException last = null;
        for (String base : bases) {
            try {
                String r = once(base + path, method, body, token);
                Prefs.get(c).edit().putString(Prefs.K_GOOD, base).apply();
                return r;
            } catch (HaException e) {
                throw e;                     // Home Assistant answered: the other address would say the same
            } catch (IOException e) {
                last = e;                    // not reachable: try the next address
            }
        }
        throw last;
    }

    private static String once(String url, String method, String body, String token) throws IOException {
        HttpURLConnection con = (HttpURLConnection) new URL(url).openConnection();
        try {
            con.setConnectTimeout(2500);
            con.setReadTimeout(10000);
            con.setRequestMethod(method);
            con.setRequestProperty("Authorization", "Bearer " + token);
            con.setRequestProperty("Content-Type", "application/json");
            if (body != null) {
                con.setDoOutput(true);
                try (OutputStream out = con.getOutputStream()) {
                    out.write(body.getBytes(StandardCharsets.UTF_8));
                }
            }
            int code = con.getResponseCode();
            InputStream in = code >= 400 ? con.getErrorStream() : con.getInputStream();
            String text = read(in);
            if (code == 401) {
                throw new HaException(code, "Home Assistant did not accept the access token.");
            }
            if (code >= 400) {
                throw new HaException(code, "Home Assistant answered " + code + ".");
            }
            return text;
        } finally {
            con.disconnect();
        }
    }

    private static String read(InputStream in) throws IOException {
        if (in == null) {
            return "";
        }
        try (InputStream s = in) {
            ByteArrayOutputStream b = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = s.read(buf)) > 0) {
                b.write(buf, 0, n);
            }
            return b.toString("UTF-8");
        }
    }

    static String domain(String entity) {
        int dot = entity.indexOf('.');
        return dot > 0 ? entity.substring(0, dot) : entity;
    }

    /** Reads one entity's state without remembering it ("missing" if Home Assistant has no such entity). */
    static String peek(Context c, String entity) throws IOException {
        try {
            return new JSONObject(request(c, "GET", "/api/states/" + entity, null)).optString("state", "unknown");
        } catch (HaException e) {
            if (e.code == 404) {
                return "missing";
            }
            throw e;
        } catch (JSONException e) {
            throw new IOException("Home Assistant sent something unexpected.");
        }
    }

    /** Reads one entity and remembers its state and name. */
    static String fetch(Context c, String entity) throws IOException {
        try {
            JSONObject o = new JSONObject(request(c, "GET", "/api/states/" + entity, null));
            String st = o.optString("state", "unknown");
            JSONObject attrs = o.optJSONObject("attributes");
            Prefs.putState(c, entity, st, attrs == null ? null : attrs.optString("friendly_name", null));
            return st;
        } catch (HaException e) {
            if (e.code == 404) {
                Prefs.putState(c, entity, "missing", null);
                return "missing";
            }
            throw e;
        } catch (JSONException e) {
            throw new IOException("Home Assistant sent something unexpected.");
        }
    }

    /**
     * Turns an entity on or off. Home Assistant answers with the states that changed: returns this entity's new
     * state from that answer (and remembers it), or null when the answer does not have it yet.
     */
    static String set(Context c, String entity, boolean on) throws IOException {
        String d = domain(entity);
        String body = "{\"entity_id\":" + JSONObject.quote(entity) + "}";
        String r = request(c, "POST", "/api/services/" + d + "/" + (on ? "turn_on" : "turn_off"), body);
        try {
            JSONArray a = new JSONArray(r);
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.getJSONObject(i);
                if (entity.equals(o.optString("entity_id"))) {
                    String st = o.optString("state", "unknown");
                    JSONObject attrs = o.optJSONObject("attributes");
                    Prefs.putState(c, entity, st, attrs == null ? null : attrs.optString("friendly_name", null));
                    return st;
                }
            }
        } catch (JSONException ignored) {
            // an answer without states: ask for the state instead
        }
        return null;
    }

    /** The name of the area (room) an entity is in, or "" if it has none. */
    static String areaName(Context c, String entity) throws IOException {
        String body = "{\"template\":" + JSONObject.quote("{{ area_name('" + entity + "') or '' }}") + "}";
        String r = request(c, "POST", "/api/template", body).trim();
        return "None".equals(r) ? "" : r;
    }

    /** Checks the address and token: returns Home Assistant's own message, e.g. "API running." */
    static String test(Context c) throws IOException {
        try {
            return new JSONObject(request(c, "GET", "/api/", null)).optString("message", "Connected");
        } catch (JSONException e) {
            return "Connected";
        }
    }

    /** Every light, switch, fan and toggle helper: {entity_id, name, state}, sorted by name. */
    static List<String[]> switchables(Context c) throws IOException {
        List<String[]> out = new ArrayList<>();
        try {
            JSONArray a = new JSONArray(request(c, "GET", "/api/states", null));
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.getJSONObject(i);
                String id = o.optString("entity_id", "");
                if (!SWITCHABLE.contains(domain(id))) {
                    continue;
                }
                JSONObject attrs = o.optJSONObject("attributes");
                String name = attrs == null ? id : attrs.optString("friendly_name", id);
                out.add(new String[]{id, name, o.optString("state", "")});
            }
        } catch (JSONException e) {
            throw new IOException("Home Assistant sent something unexpected.");
        }
        Collections.sort(out, (x, y) -> x[1].compareToIgnoreCase(y[1]));
        return out;
    }
}
