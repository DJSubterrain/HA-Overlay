using System.Drawing.Drawing2D;

namespace DoorbellOverlay;

/// <summary>
/// A framed placeholder showing where the overlay will appear. Drag it to move it
/// (even onto another monitor), drag its edges to resize, or snap it to a corner.
/// </summary>
public sealed class PositionForm : Form
{
    const int Grip = 10;
    readonly FlowLayoutPanel _buttons;
    readonly Color _accent = Color.FromArgb(79, 195, 247);

    readonly double? _ratio; // height / width

    public PositionForm(Rectangle start, double? ratio = null)
    {
        _ratio = ratio;
        Text = "Doorbell overlay position";
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        Bounds = start;
        TopMost = true;
        ShowInTaskbar = false;
        BackColor = Color.FromArgb(24, 26, 30);
        Opacity = 0.9;
        DoubleBuffered = true;
        KeyPreview = true;
        MinimumSize = new Size(180, 160);

        _buttons = new FlowLayoutPanel
        {
            AutoSize = true,
            AutoSizeMode = AutoSizeMode.GrowAndShrink,
            FlowDirection = FlowDirection.LeftToRight,
            WrapContents = true,
            BackColor = Color.Transparent,
            Padding = new Padding(0),
        };
        _buttons.Controls.Add(MakeButton("↖", "Top-left corner", () => Snap(top: true, left: true)));
        _buttons.Controls.Add(MakeButton("↗", "Top-right corner", () => Snap(top: true, left: false)));
        _buttons.Controls.Add(MakeButton("↙", "Bottom-left corner", () => Snap(top: false, left: true)));
        _buttons.Controls.Add(MakeButton("↘", "Bottom-right corner", () => Snap(top: false, left: false)));
        _buttons.Controls.Add(MakeButton("Save", "Save this position (Enter)", () => { DialogResult = DialogResult.OK; Close(); }, wide: true, primary: true));
        _buttons.Controls.Add(MakeButton("Cancel", "Cancel (Esc)", () => { DialogResult = DialogResult.Cancel; Close(); }, wide: true));
        Controls.Add(_buttons);

        KeyDown += (_, e) =>
        {
            if (e.KeyCode == Keys.Enter) { DialogResult = DialogResult.OK; Close(); }
            else if (e.KeyCode == Keys.Escape) { DialogResult = DialogResult.Cancel; Close(); }
        };
    }

    public Rectangle Result => Bounds;

    Button MakeButton(string text, string tip, Action click, bool wide = false, bool primary = false)
    {
        var b = new Button
        {
            Text = text,
            Width = wide ? 68 : 34,
            Height = 30,
            FlatStyle = FlatStyle.Flat,
            ForeColor = Color.White,
            BackColor = primary ? Color.FromArgb(0, 120, 212) : Color.FromArgb(60, 64, 72),
            Margin = new Padding(3),
            Font = new Font("Segoe UI", 9.5f, primary ? FontStyle.Bold : FontStyle.Regular),
            TabStop = false,
        };
        b.FlatAppearance.BorderSize = 0;
        new ToolTip().SetToolTip(b, tip);
        b.Click += (_, _) => click();
        return b;
    }

    void Snap(bool top, bool left)
    {
        var wa = Screen.FromRectangle(Bounds).WorkingArea;
        int m = Placement.Margin;
        Location = new Point(left ? wa.Left + m : wa.Right - Width - m, top ? wa.Top + m : wa.Bottom - Height - m);
    }

    protected override void OnLayout(LayoutEventArgs e)
    {
        base.OnLayout(e);
        if (_buttons is null) return;
        _buttons.MaximumSize = new Size(Math.Max(80, ClientSize.Width - 20), 0);
        var pref = _buttons.GetPreferredSize(_buttons.MaximumSize);
        _buttons.Location = new Point((ClientSize.Width - pref.Width) / 2, ClientSize.Height - pref.Height - 12);
    }

    protected override void OnMove(EventArgs e) { base.OnMove(e); Invalidate(); }
    protected override void OnResize(EventArgs e) { base.OnResize(e); Invalidate(); PerformLayout(); }

    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        var r = ClientRectangle;
        r.Inflate(-2, -2);
        using (var pen = new Pen(_accent, 3) { DashStyle = DashStyle.Dash })
            g.DrawRectangle(pen, r);

        // Corner grip marks
        using (var grip = new Pen(_accent, 4))
        {
            int l = 18;
            g.DrawLines(grip, new[] { new Point(r.Left, r.Top + l), new Point(r.Left, r.Top), new Point(r.Left + l, r.Top) });
            g.DrawLines(grip, new[] { new Point(r.Right - l, r.Top), new Point(r.Right, r.Top), new Point(r.Right, r.Top + l) });
            g.DrawLines(grip, new[] { new Point(r.Left, r.Bottom - l), new Point(r.Left, r.Bottom), new Point(r.Left + l, r.Bottom) });
            g.DrawLines(grip, new[] { new Point(r.Right - l, r.Bottom), new Point(r.Right, r.Bottom), new Point(r.Right, r.Bottom - l) });
        }

        var screen = Screen.FromRectangle(Bounds);
        string title = "Doorbell overlay";
        string info = $"{Width} x {Height}\nDisplay {Placement.IndexOf(screen)}{(screen.Primary ? " (main)" : "")}";
        string help = (_ratio is null ? "Drag to move • drag edges to resize" : "Drag to move • drag edges to resize (shape locked)")
                      + "\nEnter = save • Esc = cancel";

        int textBottom = _buttons.Top - 8;
        var area = new Rectangle(12, 14, ClientSize.Width - 24, Math.Max(40, textBottom - 14));
        using var titleFont = new Font("Segoe UI", 14f, FontStyle.Bold);
        using var infoFont = new Font("Segoe UI", 11f);
        using var helpFont = new Font("Segoe UI", 9f);
        var fmt = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Near };

        float y = area.Top + Math.Max(0, (area.Height - 120) / 2);
        g.DrawString(title, titleFont, new SolidBrush(Color.White), new RectangleF(area.Left, y, area.Width, 30), fmt);
        g.DrawString(info, infoFont, new SolidBrush(_accent), new RectangleF(area.Left, y + 34, area.Width, 44), fmt);
        g.DrawString(help, helpFont, new SolidBrush(Color.FromArgb(190, 190, 190)), new RectangleF(area.Left, y + 82, area.Width, 40), fmt);
    }

    protected override void WndProc(ref Message m)
    {
        const int WM_NCHITTEST = 0x84, WM_SIZING = 0x214;
        if (m.Msg == WM_SIZING && _ratio is double ratio)
        {
            var rc = System.Runtime.InteropServices.Marshal.PtrToStructure<RECT>(m.LParam);
            int edge = (int)m.WParam; // 1 L, 2 R, 3 T, 4 TL, 5 TR, 6 B, 7 BL, 8 BR
            int w = rc.Right - rc.Left, h = rc.Bottom - rc.Top;
            if (edge is 3 or 6)
            {
                w = (int)Math.Round(h / ratio);   // top/bottom: height leads
                rc.Right = rc.Left + w;
            }
            else
            {
                h = (int)Math.Round(w * ratio);   // sides/corners: width leads
                if (edge is 3 or 4 or 5) rc.Top = rc.Bottom - h; else rc.Bottom = rc.Top + h;
            }
            System.Runtime.InteropServices.Marshal.StructureToPtr(rc, m.LParam, false);
            m.Result = (IntPtr)1;
            return;
        }
        if (m.Msg == WM_NCHITTEST)
        {
            var p = PointToClient(new Point(unchecked((short)(long)m.LParam), unchecked((short)((long)m.LParam >> 16))));
            bool left = p.X <= Grip, right = p.X >= ClientSize.Width - Grip;
            bool top = p.Y <= Grip, bottom = p.Y >= ClientSize.Height - Grip;
            int hit =
                top && left ? 13 : top && right ? 14 : bottom && left ? 16 : bottom && right ? 17 :
                left ? 10 : right ? 11 : top ? 12 : bottom ? 15 : 2; // 2 = HTCAPTION (drag)
            m.Result = (IntPtr)hit;
            return;
        }
        base.WndProc(ref m);
    }
}

[System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
struct RECT { public int Left, Top, Right, Bottom; }

/// <summary>Briefly shows a big number on every monitor so you can tell them apart.</summary>
public sealed class IdentifyForm : Form
{
    public static void ShowAll()
    {
        foreach (var s in Screen.AllScreens)
        {
            var f = new IdentifyForm(Placement.IndexOf(s), s);
            f.Show();
        }
    }

    IdentifyForm(int number, Screen s)
    {
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        ShowInTaskbar = false;
        TopMost = true;
        BackColor = Color.FromArgb(0, 120, 212);
        Size = new Size(220, 220);
        Location = new Point(s.Bounds.Left + (s.Bounds.Width - Width) / 2, s.Bounds.Top + (s.Bounds.Height - Height) / 2);
        var label = new Label
        {
            Dock = DockStyle.Fill,
            Text = number.ToString(),
            ForeColor = Color.White,
            Font = new Font("Segoe UI", 96f, FontStyle.Bold),
            TextAlign = ContentAlignment.MiddleCenter,
        };
        Controls.Add(label);
        var t = new System.Windows.Forms.Timer { Interval = 2500 };
        t.Tick += (_, _) => { t.Stop(); t.Dispose(); Close(); };
        t.Start();
    }
}
