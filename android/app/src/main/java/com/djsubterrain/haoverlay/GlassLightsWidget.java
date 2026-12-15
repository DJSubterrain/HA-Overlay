package com.djsubterrain.haoverlay;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.widget.RemoteViews;

import java.util.LinkedHashSet;
import java.util.Set;

/**
 * "Glass lights": Home Assistant lights and switches as glass buttons with nothing behind them. A key glows amber
 * while its light is on; a tap switches it. States are read when the widget is added, after each tap, every
 * 15 minutes (RefreshJob) and whenever the app is opened.
 */
public class GlassLightsWidget extends AppWidgetProvider {
    static final String ACTION_TAP = "com.djsubterrain.haoverlay.TAP";
    static final String EXTRA_ENTITY = "entity";

    private static final int DARK_INK = 0xFF2A1E00;
    private static final int LIGHT_INK = 0xFFFFFFFF;

    @Override
    public void onUpdate(Context c, AppWidgetManager mgr, int[] ids) {
        for (int id : ids) {
            render(c, mgr, id);
        }
        RefreshJob.schedule(c);
        refreshAsync(c, null);
    }

    @Override
    public void onAppWidgetOptionsChanged(Context c, AppWidgetManager mgr, int id, Bundle options) {
        render(c, mgr, id);
    }

    @Override
    public void onDeleted(Context c, int[] ids) {
        for (int id : ids) {
            Prefs.deleteWidget(c, id);
        }
    }

    @Override
    public void onDisabled(Context c) {
        RefreshJob.cancel(c);
    }

    @Override
    public void onReceive(Context c, Intent intent) {
        super.onReceive(c, intent);
        if (!ACTION_TAP.equals(intent.getAction())) {
            return;
        }
        String entity = intent.getStringExtra(EXTRA_ENTITY);
        if (entity == null) {
            return;
        }
        final Context app = c.getApplicationContext();
        final PendingResult pending = goAsync();
        new Thread(() -> {
            String before = Prefs.state(app, entity);
            boolean on = !"on".equals(before);
            try {
                Prefs.putState(app, entity, on ? "on" : "off", null);     // show it at once
                renderAll(app);
                Ha.set(app, entity, on);
                Thread.sleep(700);                                         // let Home Assistant catch up
                Ha.fetch(app, entity);
            } catch (Exception e) {
                Prefs.putState(app, entity, before == null ? "unknown" : before, null);   // it did not happen
            } finally {
                renderAll(app);
                pending.finish();
            }
        }).start();
    }

    // ------------------------------------------------------------ refreshing

    static int[] allIds(Context c) {
        return AppWidgetManager.getInstance(c).getAppWidgetIds(new ComponentName(c, GlassLightsWidget.class));
    }

    /** Reads the state of every entity on every widget, then redraws them. Blocks: call off the main thread. */
    static void refresh(Context c) {
        Set<String> entities = new LinkedHashSet<>();
        for (int id : allIds(c)) {
            entities.addAll(Prefs.widget(c, id).ids);
        }
        for (String e : entities) {
            try {
                Ha.fetch(c, e);
            } catch (Exception ignored) {
                // unreachable for now: keep the last known state
            }
        }
        renderAll(c);
    }

    static void refreshAsync(Context c, Runnable done) {
        final Context app = c.getApplicationContext();
        new Thread(() -> {
            refresh(app);
            if (done != null) {
                done.run();
            }
        }).start();
    }

    // ------------------------------------------------------------ drawing

    static void renderAll(Context c) {
        AppWidgetManager mgr = AppWidgetManager.getInstance(c);
        for (int id : allIds(c)) {
            render(c, mgr, id);
        }
    }

    static void render(Context c, AppWidgetManager mgr, int wid) {
        Prefs.Widget w = Prefs.widget(c, wid);
        String pkg = c.getPackageName();
        RemoteViews root = new RemoteViews(pkg, R.layout.widget_root);
        root.removeAllViews(R.id.rows);

        if (w.ids.isEmpty()) {
            // not set up yet (or added from somewhere that skipped the setup screen): one key that opens it
            RemoteViews row = new RemoteViews(pkg, R.layout.widget_row);
            RemoteViews k = new RemoteViews(pkg, R.layout.widget_key);
            paintKey(k, w, false, 0.0f);
            setText(k, "Choose lights", "Tap to set up");
            Intent open = new Intent(c, ConfigActivity.class)
                    .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, wid)
                    .setData(Uri.parse("hao://setup/" + wid))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            k.setOnClickPendingIntent(R.id.key, PendingIntent.getActivity(c, wid, open,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
            row.addView(R.id.row, k);
            root.addView(R.id.rows, row);
            mgr.updateAppWidget(wid, root);
            return;
        }

        int n = w.ids.size();
        int cols = w.cols > 0 ? Math.min(w.cols, n) : Math.min(n, 4);
        int rows = (n + cols - 1) / cols;

        // hide the bulb when the keys are too short for it
        Bundle opt = mgr.getAppWidgetOptions(wid);
        int minH = opt == null ? 0 : opt.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 0);
        boolean bulb = minH == 0 || minH / rows >= 70;

        for (int r = 0; r < rows; r++) {
            RemoteViews row = new RemoteViews(pkg, R.layout.widget_row);
            for (int col = 0; col < cols; col++) {
                int i = r * cols + col;
                RemoteViews k = new RemoteViews(pkg, R.layout.widget_key);
                if (i >= n) {
                    k.setViewVisibility(R.id.key, View.INVISIBLE);       // keeps the keys of the last row the same width
                    row.addView(R.id.row, k);
                    continue;
                }
                String entity = w.ids.get(i);
                String st = Prefs.state(c, entity);
                boolean lit = "on".equals(st);
                paintKey(k, w, lit, 1.0f);
                k.setViewVisibility(R.id.bulb, bulb ? View.VISIBLE : View.GONE);
                String name = w.names.get(i);
                if (name == null || name.isEmpty()) {
                    name = Prefs.friendly(c, entity);
                }
                setText(k, name == null || name.isEmpty() ? entity : name, label(st));
                Intent tap = new Intent(c, GlassLightsWidget.class)
                        .setAction(ACTION_TAP)
                        .putExtra(EXTRA_ENTITY, entity)
                        .setData(Uri.parse("hao://tap/" + wid + "/" + i));
                k.setOnClickPendingIntent(R.id.key, PendingIntent.getBroadcast(c, wid * 100 + i, tap,
                        PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
                row.addView(R.id.row, k);
            }
            root.addView(R.id.rows, row);
        }
        mgr.updateAppWidget(wid, root);
    }

    private static void paintKey(RemoteViews k, Prefs.Widget w, boolean lit, float unused) {
        k.setViewVisibility(R.id.lit, lit ? View.VISIBLE : View.GONE);
        k.setViewVisibility(R.id.glass, lit ? View.GONE : View.VISIBLE);
        k.setInt(R.id.glass, "setColorFilter", w.tint == Prefs.TINT_SMOKE ? 0xFF141A2E : 0xFFFFFFFF);
        k.setInt(R.id.glass, "setImageAlpha", Math.round(Math.max(5, Math.min(90, w.opacity)) * 2.55f));
        k.setViewVisibility(R.id.text_glass, lit ? View.GONE : View.VISIBLE);
        k.setViewVisibility(R.id.text_lit, lit ? View.VISIBLE : View.GONE);
        k.setInt(R.id.bulb, "setColorFilter", lit ? DARK_INK : LIGHT_INK);
    }

    /** Both sets of words get the text; the key shows the shadowed white set on glass and the plain dark set when lit. */
    private static void setText(RemoteViews k, String name, String state) {
        k.setTextViewText(R.id.name, name);
        k.setTextViewText(R.id.state, state);
        k.setTextViewText(R.id.name_lit, name);
        k.setTextViewText(R.id.state_lit, state);
    }

    static String label(String st) {
        if (st == null) {
            return "…";
        }
        switch (st) {
            case "on":
                return "On";
            case "off":
                return "Off";
            case "missing":
                return "Not found";
            case "unavailable":
                return "Offline";
            default:
                return st;
        }
    }
}
