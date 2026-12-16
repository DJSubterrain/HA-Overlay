package com.djsubterrain.haoverlay;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.TypedValue;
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
    private static final int GLOW = 0xFFFFE08A;
    private static final java.util.Map<Integer, String> LAST_SIZE_NOTE = new java.util.HashMap<>();

    @Override
    public void onUpdate(Context c, AppWidgetManager mgr, int[] ids) {
        Prefs.log(c, "update for widgets " + java.util.Arrays.toString(ids));
        for (int id : ids) {
            render(c, mgr, id);
        }
        RefreshJob.schedule(c);
        refreshAsync(c, null);
    }

    @Override
    public void onAppWidgetOptionsChanged(Context c, AppWidgetManager mgr, int id, Bundle options) {
        Prefs.log(c, "size changed for widget " + id);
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
        // Glass lights and Glass tile each say this when their own last widget goes; stop only when both are gone
        if (allIds(c).length == 0) {
            RefreshJob.cancel(c);
        }
    }

    /** Sends commands one at a time, in the order they were tapped. */
    private static final java.util.concurrent.ExecutorService SEND =
            java.util.concurrent.Executors.newSingleThreadExecutor();
    /** Checks afterwards, without holding up the next tap. */
    private static final java.util.concurrent.ExecutorService CHECK =
            java.util.concurrent.Executors.newSingleThreadExecutor();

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
        // Android hands the app its next tap only once this one is finished, so it is finished as soon as Home
        // Assistant has the command; checking that the light followed happens afterwards, in the background.
        final PendingResult pending = goAsync();
        final long seq = nextTap(entity);
        final long tapTime = System.currentTimeMillis();
        final String before = Prefs.state(app, entity);
        // Android 12+: the launcher has already flipped the key and says which way; older: switch to the opposite
        final boolean on = intent.hasExtra(RemoteViews.EXTRA_CHECKED)
                ? intent.getBooleanExtra(RemoteViews.EXTRA_CHECKED, false) : !"on".equals(before);
        final String want = on ? "on" : "off";
        Prefs.putState(app, entity, want, null);
        SEND.execute(() -> {
            String now;
            try {
                if (!isLatest(entity, seq)) {
                    return;                  // tapped again already: only the last tap's command needs sending
                }
                renderFor(app, entity);      // the widget's saved picture matches what the launcher shows
                long t0 = System.currentTimeMillis();
                now = Ha.set(app, entity, on);
                Prefs.log(app, "tap: " + entity + " -> " + want + " (Home Assistant answered in "
                        + (System.currentTimeMillis() - t0) + " ms, " + (t0 - tapTime) + " ms to start)");
            } catch (Exception e) {
                if (isLatest(entity, seq)) {
                    Prefs.putState(app, entity, before == null ? "unknown" : before, null);   // it did not happen
                    renderFor(app, entity);
                }
                Prefs.log(app, "tap on " + entity + " failed: " + e.getMessage());
                return;
            } finally {
                pending.finish();
            }
            final String answered = now;
            CHECK.execute(() -> confirm(app, entity, want, answered, seq, tapTime));
        });
    }

    /**
     * Many lights report their new state a moment after Home Assistant has sent the command. The key keeps showing
     * what was asked for while this checks a few times; only a state that is still different after that (the light did
     * not switch, or something switched it back) replaces it. Then the other keys are brought up to date.
     */
    private static void confirm(Context app, String entity, String want, String now, long seq, long tapTime) {
        try {
            long[] waits = {300, 700, 1500, 2500};
            for (int i = 0; !want.equals(now) && i < waits.length && isLatest(entity, seq); i++) {
                Thread.sleep(waits[i]);
                now = Ha.peek(app, entity);
            }
            if (!isLatest(entity, seq)) {
                return;                      // tapped again meanwhile: that tap decides what the key shows
            }
            Prefs.putState(app, entity, now, null);
            if (!want.equals(now)) {
                Prefs.log(app, entity + " is " + now + " 5 seconds after the tap");
                renderFor(app, entity);      // the light did not follow: show what it really is
            }
        } catch (Exception e) {
            if (isLatest(entity, seq)) {
                Prefs.putState(app, entity, want, null);   // sent, but checking failed: keep what was asked for
            }
            Prefs.log(app, "checking " + entity + " after the tap failed: " + e.getMessage());
        }
        if (isLatest(entity, seq) && System.currentTimeMillis() - tapTime < 10000) {
            syncOthers(app, entity);
        }
    }

    // ------------------------------------------------------------ taps in order

    private static final java.util.Map<String, Long> LATEST_TAP = new java.util.HashMap<>();
    private static long tapCount;

    /** Numbers each tap, so a slower earlier tap never overwrites what a later tap on the same light shows. */
    private static synchronized long nextTap(String entity) {
        LATEST_TAP.put(entity, ++tapCount);
        return tapCount;
    }

    private static synchronized boolean isLatest(String entity, long seq) {
        Long l = LATEST_TAP.get(entity);
        return l != null && l == seq;
    }

    // ------------------------------------------------------------ refreshing

    private static long lastSync;

    /**
     * After a tap, brings the other buttons up to date too (lights switched elsewhere since the last refresh),
     * at most once every 30 seconds. Blocks: call off the main thread.
     */
    static void syncOthers(Context c, String tapped) {
        long now = System.currentTimeMillis();
        if (now - lastSync < 30000) {
            return;
        }
        lastSync = now;
        Set<String> entities = new LinkedHashSet<>();
        for (int id : allIds(c)) {
            entities.addAll(Prefs.widget(c, id).ids);
        }
        entities.remove(tapped);
        for (String e : entities) {
            String before = Prefs.state(c, e);
            try {
                if (!Ha.fetch(c, e).equals(before)) {
                    renderFor(c, e);
                }
            } catch (Exception ignored) {
                // unreachable for now: keep the last known state
            }
        }
    }

    /** Every Glass lights widget and every Glass tile on the home screen. */
    static int[] allIds(Context c) {
        AppWidgetManager mgr = AppWidgetManager.getInstance(c);
        int[] rows = mgr.getAppWidgetIds(new ComponentName(c, GlassLightsWidget.class));
        int[] tiles = mgr.getAppWidgetIds(new ComponentName(c, GlassTileWidget.class));
        int[] all = java.util.Arrays.copyOf(rows, rows.length + tiles.length);
        System.arraycopy(tiles, 0, all, rows.length, tiles.length);
        return all;
    }

    /** True for a Glass tile (one light), false for a Glass lights widget (a row of them). */
    static boolean isTile(Context c, int wid) {
        android.appwidget.AppWidgetProviderInfo info = AppWidgetManager.getInstance(c).getAppWidgetInfo(wid);
        return info != null && info.provider != null
                && GlassTileWidget.class.getName().equals(info.provider.getClassName());
    }

    /** Redraws only the widgets that show this entity: a tap need not redraw every widget. */
    static void renderFor(Context c, String entity) {
        AppWidgetManager mgr = AppWidgetManager.getInstance(c);
        for (int id : allIds(c)) {
            if (Prefs.widget(c, id).ids.contains(entity)) {
                render(c, mgr, id);
            }
        }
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
        try {
            draw(c, mgr, wid);
        } catch (RuntimeException e) {
            Prefs.log(c, "drawing widget " + wid + " failed: " + App.stack(e));
        }
    }

    private static void draw(Context c, AppWidgetManager mgr, int wid) {
        Prefs.Widget w = Prefs.widget(c, wid);
        boolean tile = isTile(c, wid);
        if (w.ids.isEmpty() && !tile && Prefs.adoptOrphan(c, wid, allIds(c))) {
            w = Prefs.widget(c, wid);
        }
        String pkg = c.getPackageName();
        RemoteViews root = new RemoteViews(pkg, R.layout.widget_root);
        root.removeAllViews(R.id.rows);

        if (w.ids.isEmpty()) {
            // not set up yet (or added from somewhere that skipped the setup screen): one key that opens it
            RemoteViews row = new RemoteViews(pkg, R.layout.widget_row);
            RemoteViews k = new RemoteViews(pkg, R.layout.widget_key);
            paintKey(k, w, false, 0.0f);
            if (Build.VERSION.SDK_INT >= 31) {
                k.setViewVisibility(R.id.toggle, View.GONE);            // the key opens the setup instead
            }
            setText(k, tile ? "Choose a light" : "Choose lights", "Tap to set up");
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

        if (tile && w.ids.size() > 1) {
            // a tile shows one light, whatever was saved
            w.ids.subList(1, w.ids.size()).clear();
            w.names.subList(1, w.names.size()).clear();
        }
        int n = w.ids.size();
        int cols = w.cols > 0 ? Math.min(w.cols, n) : Math.min(n, 4);
        int rows = (n + cols - 1) / cols;

        // the widget's size in dp (portrait: the narrowest width and the tallest height)
        Bundle opt = mgr.getAppWidgetOptions(wid);
        int wDp = opt == null ? 0 : opt.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 0);
        int hDp = opt == null ? 0 : opt.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 0);
        // square keys: as large as both the width and the height allow (the widget sets their size, Android 12 and later)
        int side = (wDp - 4) / cols - 6;
        side = Math.min(side, (hDp - 4) / rows - 6);
        boolean square = w.square && Build.VERSION.SDK_INT >= 31;
        int keyH = square ? side : (hDp > 0 ? (hDp - 4) / rows - 6 : 0);
        boolean bulb = keyH == 0 || keyH >= 72;
        String sizeNote = "widget " + wid + ": " + wDp + " x " + hDp + " dp, " + cols + " x " + rows
                + (square ? ", square keys (about " + side + " dp)" : ", stretched keys" + (w.square ? " (square is on, but "
                + "Android is older than 12)" : ""));
        if (!sizeNote.equals(LAST_SIZE_NOTE.get(wid))) {
            LAST_SIZE_NOTE.put(wid, sizeNote);
            Prefs.log(c, sizeNote);
        }

        if (w.square && Build.VERSION.SDK_INT >= 31) {
            // One layout for each size of square key. The launcher picks the one that fits as the widget is resized,
            // without waiting for Android to tell the widget its new size (some launchers tell it late).
            try {
                java.util.Map<android.util.SizeF, RemoteViews> bySize = new java.util.LinkedHashMap<>();
                for (int s : SQUARE_SIDES) {
                    bySize.put(new android.util.SizeF(cols * (s + 6) + 4, rows * (s + 6) + 4),
                            keys(c, wid, w, n, cols, rows, true, s, s >= 72));
                }
                mgr.updateAppWidget(wid, new RemoteViews(bySize));
                return;
            } catch (RuntimeException e) {
                // the square layouts failed on this phone: stretched keys rather than a crash, and say why in the log
                Prefs.log(c, "square keys failed, using stretched ones: " + App.stack(e));
            }
        }
        mgr.updateAppWidget(wid, keys(c, wid, w, n, cols, rows, false, 0, bulb));
    }

    /** The key sizes (dp) the square layouts are made for; the launcher uses the largest that fits. */
    private static final int[] SQUARE_SIDES = {40, 48, 56, 64, 72, 80, 90, 100, 112, 126, 142, 160};

    private static RemoteViews keys(Context c, int wid, Prefs.Widget w, int n, int cols, int rows,
                                    boolean square, int side, boolean bulb) {
        String pkg = c.getPackageName();
        RemoteViews root = new RemoteViews(pkg, R.layout.widget_root);
        root.removeAllViews(R.id.rows);
        // small keys get smaller words, and a name on one line, so it all fits
        float nameSp = square && side < 64 ? 11 : 13;
        float stateSp = square && side < 64 ? 10 : 12;
        for (int r = 0; r < rows; r++) {
            RemoteViews row = new RemoteViews(pkg, R.layout.widget_row);
            for (int col = 0; col < cols; col++) {
                int i = r * cols + col;
                RemoteViews k = new RemoteViews(pkg, square ? R.layout.widget_key_sq : R.layout.widget_key);
                if (square) {
                    k.setViewLayoutWidth(R.id.key, side, TypedValue.COMPLEX_UNIT_DIP);
                    k.setViewLayoutHeight(R.id.key, side, TypedValue.COMPLEX_UNIT_DIP);
                    k.setTextViewTextSize(R.id.name, TypedValue.COMPLEX_UNIT_SP, nameSp);
                    k.setTextViewTextSize(R.id.state, TypedValue.COMPLEX_UNIT_SP, stateSp);
                    if (side < 64) {
                        k.setInt(R.id.name, "setMaxLines", 1);
                    }
                }
                if (i >= n) {
                    k.setViewVisibility(R.id.key, View.INVISIBLE);       // keeps the keys of the last row the same width
                    row.addView(R.id.row, k);
                    continue;
                }
                String entity = w.ids.get(i);
                String st = Prefs.state(c, entity);
                boolean lit = "on".equals(st);
                paintKey(k, w, lit, 1.0f);
                if (Build.VERSION.SDK_INT >= 31) {
                    // the bulb is part of the toggle, so it changes colour together with the glow
                    k.setViewVisibility(R.id.bulb, View.GONE);
                    k.setInt(R.id.toggle, "setBackgroundResource", bulb ? R.drawable.key_toggle_bulb : R.drawable.key_toggle);
                    // "On"/"Off" would lag behind the glow: the glow says it; only other states get words
                    k.setViewVisibility(R.id.state, "on".equals(st) || "off".equals(st) ? View.GONE : View.VISIBLE);
                } else {
                    k.setViewVisibility(R.id.bulb, bulb ? View.VISIBLE : View.GONE);
                }
                String name = w.names.get(i);
                if (name == null || name.isEmpty()) {
                    name = Prefs.friendly(c, entity);
                }
                setText(k, name == null || name.isEmpty() ? entity : name, label(st));
                Intent tap = new Intent(c, GlassLightsWidget.class)
                        .setAction(ACTION_TAP)
                        .addFlags(Intent.FLAG_RECEIVER_FOREGROUND)       // delivered at once, not queued behind
                                                                         // other apps' background broadcasts
                        .putExtra(EXTRA_ENTITY, entity)
                        .setData(Uri.parse("hao://tap/" + wid + "/" + i));
                if (Build.VERSION.SDK_INT >= 31) {
                    // the key is a toggle: the launcher lights or dims it at once, then tells the app which way it went
                    // (the intent must be mutable so Android can add that)
                    k.setCompoundButtonChecked(R.id.toggle, lit);
                    k.setOnCheckedChangeResponse(R.id.toggle, RemoteViews.RemoteResponse.fromPendingIntent(
                            PendingIntent.getBroadcast(c, wid * 100 + i, tap,
                                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_MUTABLE)));
                } else {
                    k.setOnClickPendingIntent(R.id.key, PendingIntent.getBroadcast(c, wid * 100 + i, tap,
                            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
                }
                row.addView(R.id.row, k);
            }
            root.addView(R.id.rows, row);
        }
        return root;
    }

    private static void paintKey(RemoteViews k, Prefs.Widget w, boolean lit, float unused) {
        if (Build.VERSION.SDK_INT >= 31) {
            // the toggle on top draws the lit look over the glass, so the launcher can show it before the app runs
            k.setViewVisibility(R.id.lit, View.GONE);
            k.setViewVisibility(R.id.glass, View.VISIBLE);
            k.setViewVisibility(R.id.rim, View.VISIBLE);
        } else {
            k.setViewVisibility(R.id.lit, lit ? View.VISIBLE : View.GONE);
            k.setViewVisibility(R.id.glass, lit ? View.GONE : View.VISIBLE);
            k.setViewVisibility(R.id.rim, lit ? View.GONE : View.VISIBLE);     // a lit key has its own amber edge
        }
        k.setInt(R.id.glass, "setColorFilter", w.tint == Prefs.TINT_SMOKE ? 0xFF141A2E : 0xFFFFFFFF);
        k.setInt(R.id.glass, "setImageAlpha", Math.round(Math.max(5, Math.min(90, w.opacity)) * 2.55f));
        // a lit key is still see-through, so its words stay white with their shadow; the bulb and "On" glow amber
        k.setViewVisibility(R.id.text_glass, View.VISIBLE);
        k.setViewVisibility(R.id.text_lit, View.GONE);
        k.setInt(R.id.bulb, "setColorFilter", lit ? GLOW : LIGHT_INK);
        k.setTextColor(R.id.state, lit ? GLOW : LIGHT_INK);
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
