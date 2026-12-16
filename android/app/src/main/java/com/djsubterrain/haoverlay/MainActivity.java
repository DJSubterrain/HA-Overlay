package com.djsubterrain.haoverlay;

import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;

/** The app itself: where Home Assistant is, a connection test, importing the desktop app's settings, adding a widget. */
public class MainActivity extends Activity {
    private static final int REQ_IMPORT = 1;
    private Ui.Connection conn;
    private TextView status;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        build();
        GlassLightsWidget.refreshAsync(this, null);       // opening the app brings the widgets up to date
    }

    private void build() {
        LinearLayout col = Ui.page(this);
        Ui.heading(this, col, "HA Overlay for your phone");
        Ui.note(this, col, "Glass widgets for your home screen that switch Home Assistant lights and switches. "
                + "They work in any launcher.");

        Ui.heading(this, col, "Home Assistant");
        conn = new Ui.Connection(this, col);
        status = Ui.note(this, col, "");
        Ui.button(this, col, "Save and test", this::saveAndTest);
        Ui.button(this, col, "Import settings from HA Overlay on your computer…", () -> {
            Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
            startActivityForResult(i, REQ_IMPORT);
        });
        Ui.note(this, col, "On the computer: HA Overlay › Settings › Export. Tick \"Include the access token\" "
                + "only if you want it copied too, and delete the file afterwards.");

        Ui.heading(this, col, "Widgets");
        Ui.note(this, col, "Long-press your home screen, choose Widgets, and find them under HA Overlay: "
                + "\"Glass lights\" is a row of buttons, \"Glass tile\" is one button for one light (add one for each "
                + "light). Or add one from here:");
        Ui.button(this, col, "Add Glass lights to the home screen", () -> pinWidget(GlassLightsWidget.class));
        Ui.button(this, col, "Add a Glass tile to the home screen", () -> pinWidget(GlassTileWidget.class));

        Ui.heading(this, col, "Log");
        Ui.note(this, col, "What the widgets did lately, newest first. Kept on this phone only.");
        Ui.button(this, col, "Copy the log", () -> {
            android.content.ClipboardManager cm = getSystemService(android.content.ClipboardManager.class);
            cm.setPrimaryClip(android.content.ClipData.newPlainText("HA Overlay log",
                    "HA Overlay " + BuildConfig.VERSION_NAME + "\n" + Prefs.log(this)));
            Toast.makeText(this, "Copied.", Toast.LENGTH_SHORT).show();
        });
        TextView log = Ui.note(this, col, Prefs.log(this).isEmpty() ? "(empty)" : Prefs.log(this));
        log.setTextIsSelectable(true);
        log.setTypeface(android.graphics.Typeface.MONOSPACE);
        log.setTextSize(11);
    }

    private void saveAndTest() {
        conn.save(this);
        status.setText("Testing…");
        new Thread(() -> {
            String msg;
            try {
                msg = "Connected: " + Ha.test(this);
            } catch (Exception e) {
                msg = "Could not connect: " + e.getMessage();
            }
            final String m = msg;
            runOnUiThread(() -> status.setText(m));
            GlassLightsWidget.refresh(this);
        }).start();
    }

    private void pinWidget(Class<?> kind) {
        AppWidgetManager m = AppWidgetManager.getInstance(this);
        if (!m.isRequestPinAppWidgetSupported()) {
            Toast.makeText(this, "Your launcher can't add widgets from an app: add it from the launcher's widget list.",
                    Toast.LENGTH_LONG).show();
            return;
        }
        m.requestPinAppWidget(new ComponentName(this, kind), null, null);
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req != REQ_IMPORT || res != RESULT_OK || data == null || data.getData() == null) {
            return;
        }
        try {
            String msg = importOverlay(data.getData());
            build();
            Toast.makeText(this, msg, Toast.LENGTH_LONG).show();
        } catch (Exception e) {
            Toast.makeText(this, "That file could not be read: " + e.getMessage(), Toast.LENGTH_LONG).show();
        }
    }

    /** Reads a settings file exported by the desktop app: the addresses, the token if it was included, the quick controls. */
    private String importOverlay(Uri uri) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (InputStream in = getContentResolver().openInputStream(uri)) {
            byte[] buf = new byte[65536];
            int n;
            while (in != null && (n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
                if (out.size() > 80 * 1024 * 1024) {
                    throw new Exception("too big");
                }
            }
        }
        JSONObject o = new JSONObject(out.toString("UTF-8"));
        if (!"ha-overlay-settings".equals(o.optString("format"))) {
            throw new Exception("it is not an HA Overlay settings file");
        }
        JSONObject s = o.optJSONObject("settings");
        if (s == null) {
            throw new Exception("it has no settings in it");
        }
        android.content.SharedPreferences.Editor e = Prefs.get(this).edit();
        e.putString(Prefs.K_URL, s.optString("haUrl", ""));
        e.putString(Prefs.K_REMOTE, s.optString("haUrlRemote", ""));
        String token = o.optString("token", "");
        if (!token.isEmpty()) {
            e.putString(Prefs.K_TOKEN, token);
        }
        JSONArray controls = s.optJSONArray("controls");
        JSONArray keep = new JSONArray();
        if (controls != null) {
            for (int i = 0; i < controls.length(); i++) {
                JSONObject ctl = controls.optJSONObject(i);
                if (ctl != null && Ha.SWITCHABLE.contains(Ha.domain(ctl.optString("entity_id", "")))) {
                    keep.put(new JSONObject().put("entity_id", ctl.optString("entity_id")).put("name", ctl.optString("name", "")));
                }
            }
        }
        e.putString(Prefs.K_OVERLAY_CONTROLS, keep.toString());
        e.remove(Prefs.K_GOOD).apply();
        return "Imported the addresses" + (token.isEmpty() ? " (the file had no token: type it in)" : " and the token")
                + (keep.length() > 0 ? ", and " + keep.length() + " quick controls to pick from" : "") + ".";
    }
}
