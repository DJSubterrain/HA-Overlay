package com.djsubterrain.haoverlay;

import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.content.Intent;
import android.os.Bundle;
import android.text.Editable;
import android.text.TextWatcher;
import android.widget.EditText;
import android.widget.CheckBox;
import android.widget.LinearLayout;
import android.widget.RadioButton;
import android.widget.RadioGroup;
import android.widget.SeekBar;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Setting up one Glass lights widget (which lights, in the order you tick them, how many a row, and the glass),
 * or one Glass tile (which single light, its name and the glass).
 */
public class ConfigActivity extends Activity {
    private int wid = AppWidgetManager.INVALID_APPWIDGET_ID;
    private Prefs.Widget w;
    private final List<String> chosen = new ArrayList<>();
    private final Map<String, String> names = new HashMap<>();
    private LinearLayout col;
    private LinearLayout list;
    private TextView order;
    private LinearLayout namesBox;
    private boolean single;                       // a Glass tile: one light only
    private final List<CheckBox> boxes = new ArrayList<>();

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        Intent in = getIntent();
        if (in != null) {
            wid = in.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID);
        }
        setResult(RESULT_CANCELED, new Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, wid));
        if (wid == AppWidgetManager.INVALID_APPWIDGET_ID) {
            finish();
            return;
        }
        single = true;                            // every widget is a single button now (the row widget is gone)
        w = Prefs.widget(this, wid);
        if (single) {
            w.cols = 1;
            if (w.ids.size() > 1) {
                w.ids.subList(1, w.ids.size()).clear();
                w.names.subList(1, w.names.size()).clear();
            }
        }
        chosen.addAll(w.ids);
        for (int i = 0; i < w.ids.size(); i++) {
            names.put(w.ids.get(i), w.names.get(i));
        }
        if (chosen.isEmpty() && !single) {
            preselectOverlayControls();
        }
        build();
    }

    /** A new widget starts with the lights and switches from the desktop app's quick controls, if they were imported. */
    private void preselectOverlayControls() {
        try {
            JSONArray a = new JSONArray(Prefs.get(this).getString(Prefs.K_OVERLAY_CONTROLS, "[]"));
            for (int i = 0; i < a.length() && chosen.size() < 4; i++) {
                JSONObject o = a.getJSONObject(i);
                chosen.add(o.getString("entity_id"));
                names.put(o.getString("entity_id"), o.optString("name", ""));
            }
        } catch (Exception ignored) {
            // nothing imported
        }
    }

    private void build() {
        col = Ui.page(this);
        Ui.heading(this, col, single ? "Light button" : "Glass lights");
        if (!Prefs.ready(this)) {
            Ui.note(this, col, "First, where is your Home Assistant?");
            Ui.Connection conn = new Ui.Connection(this, col);
            Ui.button(this, col, "Save and load my lights", () -> {
                conn.save(this);
                build();
            });
            return;
        }

        Ui.heading(this, col, single ? "Light or switch" : "Lights and switches");
        order = Ui.note(this, col, "");
        list = new LinearLayout(this);
        list.setOrientation(LinearLayout.VERTICAL);
        col.addView(list);
        TextView loading = Ui.note(this, list, "Loading from Home Assistant…");
        new Thread(() -> {
            try {
                List<String[]> all = Ha.switchables(this);
                runOnUiThread(() -> fill(all));
            } catch (Exception e) {
                runOnUiThread(() -> loading.setText("Could not load your lights: " + e.getMessage()
                        + "\nCheck the address and token in the HA Overlay app."));
            }
        }).start();

        Ui.heading(this, col, single ? "Name" : "Names");
        Ui.note(this, col, single ? "What the button says. Edit it, or clear it to use its name from Home Assistant."
                : "What each button says. Edit a name, or clear it to use its name from Home Assistant.");
        namesBox = new LinearLayout(this);
        namesBox.setOrientation(LinearLayout.VERTICAL);
        col.addView(namesBox);
        Ui.button(this, col, single ? "Use the room name" : "Use room names", this::useRoomNames);

        if (!single) {
            buildLayout();
        }
        buildGlass();
    }

    /** Square or stretched buttons, and how many a row (Glass lights only: a tile is one square button). */
    private void buildLayout() {
        Ui.heading(this, col, "Layout");
        CheckBox sq = new CheckBox(this);
        sq.setText("Square buttons");
        sq.setChecked(w.square);
        sq.setOnCheckedChangeListener((v, on) -> w.square = on);
        col.addView(sq);
        RadioGroup cols = new RadioGroup(this);
        String[] colNames = {"All in one row (up to 4)", "1 a row", "2 a row", "3 a row", "4 a row"};
        for (int i = 0; i < colNames.length; i++) {
            RadioButton r = new RadioButton(this);
            r.setText(colNames[i]);
            r.setId(100 + i);
            cols.addView(r);
        }
        cols.check(100 + Math.max(0, Math.min(4, w.cols)));
        cols.setOnCheckedChangeListener((g, id) -> w.cols = id - 100);
        col.addView(cols);
    }

    private void buildGlass() {
        Ui.heading(this, col, "Theme");
        boolean themes = android.os.Build.VERSION.SDK_INT >= 31;
        if (!themes) {
            Ui.note(this, col, "Material You, Light and Dark need Android 12 or later: this phone shows glass.");
        }
        RadioGroup look = new RadioGroup(this);
        String[] looks = {"Clear glass", "Smoked glass", "Material You (your wallpaper's colours)",
                "Light (frosted white)", "Dark (near black)"};
        int[] values = {Prefs.THEME_GLASS, Prefs.THEME_SMOKE, Prefs.THEME_YOU, Prefs.THEME_LIGHT, Prefs.THEME_DARK};
        for (int i = 0; i < looks.length; i++) {
            if (!themes && i >= 2) {
                break;
            }
            RadioButton r = new RadioButton(this);
            r.setText(looks[i]);
            r.setId(200 + values[i]);
            look.addView(r);
        }
        if (!themes && !GlassLightsWidget.glassy(w.theme)) {
            w.theme = Prefs.THEME_GLASS;
        }
        look.check(200 + w.theme);
        look.setOnCheckedChangeListener((g, id) -> {
            w.theme = id - 200;
            // older phones only know clear and smoked glass: keep that choice for them too
            w.tint = w.theme == Prefs.THEME_SMOKE ? Prefs.TINT_SMOKE : Prefs.TINT_LIGHT;
        });
        col.addView(look);

        TextView strength = Ui.note(this, col, "");
        SeekBar bar = new SeekBar(this);
        bar.setMax(85);
        bar.setProgress(Math.max(0, w.opacity - 5));
        strength.setText("Glass strength (clear and smoked glass): " + w.opacity + "%");
        bar.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override
            public void onProgressChanged(SeekBar s, int p, boolean user) {
                w.opacity = p + 5;
                strength.setText("Glass strength (clear and smoked glass): " + w.opacity + "%");
            }

            @Override
            public void onStartTrackingTouch(SeekBar s) { }

            @Override
            public void onStopTrackingTouch(SeekBar s) { }
        });
        col.addView(bar);

        Ui.button(this, col, "Save", this::save);
        showOrder();
        showNames();
    }

    private void fill(List<String[]> all) {
        list.removeAllViews();
        boxes.clear();
        if (all.isEmpty()) {
            Ui.note(this, list, "Home Assistant has no lights or switches to show.");
            return;
        }
        // the ones already chosen first, in their order, then the rest by name
        List<String[]> sorted = new ArrayList<>();
        for (String id : chosen) {
            for (String[] e : all) {
                if (e[0].equals(id)) {
                    sorted.add(e);
                }
            }
        }
        for (String[] e : all) {
            if (!chosen.contains(e[0])) {
                sorted.add(e);
            }
        }
        for (String[] e : sorted) {
            if (!names.containsKey(e[0]) || names.get(e[0]) == null || names.get(e[0]).isEmpty()) {
                names.put(e[0], "");
            }
            Prefs.putState(this, e[0], e[2], e[1]);
            CheckBox cb = new CheckBox(this);
            boxes.add(cb);
            cb.setText(e[1] + "\n" + e[0]);
            cb.setChecked(chosen.contains(e[0]));
            cb.setOnCheckedChangeListener((v, on) -> {
                if (single && on) {
                    // a tile has one light: ticking another one replaces it
                    chosen.clear();
                    for (CheckBox other : boxes) {
                        if (other != v && other.isChecked()) {
                            other.setChecked(false);
                        }
                    }
                }
                chosen.remove(e[0]);
                if (on) {
                    chosen.add(e[0]);
                }
                showOrder();
                showNames();
            });
            list.addView(cb);
        }
        showNames();             // the names from Home Assistant are known now
        showOrder();
    }

    /** One name box for each chosen light, in their order. */
    private void showNames() {
        if (namesBox == null) {
            return;
        }
        namesBox.removeAllViews();
        for (String id : chosen) {
            String friendly = Prefs.friendly(this, id);
            String current = names.get(id);
            // the box starts with the name in use (yours, or Home Assistant's), so it can be edited rather than retyped
            String start = current == null || current.isEmpty() ? (friendly == null ? "" : friendly) : current;
            EditText e = Ui.field(this, namesBox, friendly == null ? id : friendly, start, false);
            e.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_FLAG_CAP_WORDS);
            e.setHint(friendly == null ? id : friendly);
            e.addTextChangedListener(new TextWatcher() {
                @Override
                public void beforeTextChanged(CharSequence s, int a, int b, int c) { }

                @Override
                public void onTextChanged(CharSequence s, int a, int b, int c) { }

                @Override
                public void afterTextChanged(Editable s) {
                    names.put(id, s.toString().trim());
                }
            });
        }
    }

    /** Fills each name with the room (area) the light is in, in Home Assistant. */
    private void useRoomNames() {
        if (chosen.isEmpty()) {
            Toast.makeText(this, single ? "Tick a light first." : "Tick some lights first.", Toast.LENGTH_SHORT).show();
            return;
        }
        final List<String> ids = new ArrayList<>(chosen);
        new Thread(() -> {
            int found = 0;
            String error = null;
            for (String id : ids) {
                try {
                    String area = Ha.areaName(this, id);
                    if (!area.isEmpty()) {
                        names.put(id, area);
                        found++;
                    }
                } catch (Exception e) {
                    error = e.getMessage();
                }
            }
            final int f = found;
            final String err = error;
            runOnUiThread(() -> {
                showNames();
                showOrder();
                Toast.makeText(this, err != null && f == 0 ? "Could not read the rooms: " + err
                        : f == ids.size() ? "Room names filled in." : f + " of " + ids.size()
                        + " have a room in Home Assistant; the others keep their names.", Toast.LENGTH_LONG).show();
            });
        }).start();
    }

    private void showOrder() {
        if (order == null) {
            return;
        }
        if (chosen.isEmpty()) {
            order.setText(single ? "Tick the light or switch this button controls."
                    : "Tick the ones you want, in the order they should appear.");
            return;
        }
        if (single) {
            String n = names.get(chosen.get(0));
            if (n == null || n.isEmpty()) {
                n = Prefs.friendly(this, chosen.get(0));
            }
            order.setText("This button: " + (n == null ? chosen.get(0) : n));
            return;
        }
        StringBuilder sb = new StringBuilder("Order: ");
        for (int i = 0; i < chosen.size(); i++) {
            String n = names.get(chosen.get(i));
            if (n == null || n.isEmpty()) {
                n = Prefs.friendly(this, chosen.get(i));
            }
            sb.append(i == 0 ? "" : ", ").append(n == null ? chosen.get(i) : n);
        }
        order.setText(sb);
    }

    private void save() {
        if (chosen.isEmpty()) {
            Toast.makeText(this, single ? "Tick a light or switch." : "Tick at least one light or switch.",
                    Toast.LENGTH_SHORT).show();
            return;
        }
        w.ids.clear();
        w.names.clear();
        for (String id : chosen) {
            w.ids.add(id);
            String n = names.get(id);
            w.names.add(n == null ? "" : n);
        }
        Prefs.saveWidget(this, wid, w);
        GlassLightsWidget.render(this, AppWidgetManager.getInstance(this), wid);
        RefreshJob.schedule(this);
        GlassLightsWidget.refreshAsync(this, null);
        setResult(RESULT_OK, new Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, wid));
        finish();
    }
}
