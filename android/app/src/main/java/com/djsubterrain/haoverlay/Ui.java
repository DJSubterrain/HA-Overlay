package com.djsubterrain.haoverlay;

import android.app.Activity;
import android.graphics.Typeface;
import android.text.InputType;
import android.util.TypedValue;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/** Small helpers for screens built in code. */
final class Ui {
    private Ui() { }

    static int dp(Activity a, float v) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, a.getResources().getDisplayMetrics()));
    }

    static LinearLayout page(Activity a) {
        ScrollView sv = new ScrollView(a);
        sv.setFitsSystemWindows(true);
        LinearLayout col = new LinearLayout(a);
        col.setOrientation(LinearLayout.VERTICAL);
        int p = dp(a, 20);
        col.setPadding(p, p, p, p);
        sv.addView(col);
        a.setContentView(sv);
        return col;
    }

    static TextView heading(Activity a, LinearLayout col, String text) {
        TextView t = new TextView(a);
        t.setText(text);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
        t.setTypeface(Typeface.DEFAULT_BOLD);
        t.setPadding(0, dp(a, 16), 0, dp(a, 6));
        col.addView(t);
        return t;
    }

    static TextView note(Activity a, LinearLayout col, String text) {
        TextView t = new TextView(a);
        t.setText(text);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        t.setAlpha(0.8f);
        t.setPadding(0, 0, 0, dp(a, 8));
        col.addView(t);
        return t;
    }

    static EditText field(Activity a, LinearLayout col, String label, String value, boolean secret) {
        TextView l = new TextView(a);
        l.setText(label);
        l.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        l.setPadding(0, dp(a, 8), 0, 0);
        col.addView(l);
        EditText e = new EditText(a);
        e.setSingleLine(true);
        e.setText(value);
        e.setInputType(secret
                ? InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
                : InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        col.addView(e, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        return e;
    }

    static Button button(Activity a, LinearLayout col, String text, Runnable onClick) {
        Button b = new Button(a);
        b.setText(text);
        b.setAllCaps(false);
        b.setOnClickListener(v -> onClick.run());
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(a, 6);
        col.addView(b, lp);
        return b;
    }

    /** The address and token fields, shared by the app and the widget's setup screen. */
    static final class Connection {
        final EditText url;
        final EditText remote;
        final EditText token;

        Connection(Activity a, LinearLayout col) {
            url = field(a, col, "Home Assistant address at home", Prefs.get(a).getString(Prefs.K_URL, ""), false);
            url.setHint("http://192.168.1.100:8123");
            remote = field(a, col, "Remote address (optional, e.g. Home Assistant Cloud)", Prefs.get(a).getString(Prefs.K_REMOTE, ""), false);
            remote.setHint("https://xxxx.ui.nabu.casa");
            token = field(a, col, "Long-lived access token", Prefs.token(a), true);
            token.setHint("Home Assistant › your profile › Security");
        }

        void save(Activity a) {
            Prefs.get(a).edit()
                    .putString(Prefs.K_URL, url.getText().toString().trim())
                    .putString(Prefs.K_REMOTE, remote.getText().toString().trim())
                    .putString(Prefs.K_TOKEN, token.getText().toString().trim())
                    .remove(Prefs.K_GOOD)
                    .apply();
        }
    }
}
