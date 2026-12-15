package com.djsubterrain.haoverlay;

import android.app.Application;

import java.io.PrintWriter;
import java.io.StringWriter;

/** Writes any crash into the app's log (Copy the log), so it can be looked at, then lets Android handle it as usual. */
public class App extends Application {
    @Override
    public void onCreate() {
        super.onCreate();
        final Thread.UncaughtExceptionHandler before = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((t, e) -> {
            try {
                Prefs.log(this, "CRASH: " + stack(e));
            } catch (Throwable ignored) {
                // the crash itself matters more
            }
            if (before != null) {
                before.uncaughtException(t, e);
            }
        });
    }

    static String stack(Throwable e) {
        StringWriter sw = new StringWriter();
        e.printStackTrace(new PrintWriter(sw));
        String s = sw.toString();
        return s.length() > 2500 ? s.substring(0, 2500) : s;
    }
}
