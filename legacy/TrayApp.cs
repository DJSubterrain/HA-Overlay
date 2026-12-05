using System.Drawing.Drawing2D;

namespace DoorbellOverlay;

public sealed class TrayApp : ApplicationContext
{
    AppSettings _settings;
    readonly NotifyIcon _tray;
    readonly OverlayForm _overlay;
    HaClient? _ha;
    CancellationTokenSource? _haCts;
    string _status = "Not connected";
    SettingsForm? _settingsForm;

    public static Icon AppIcon { get; } = MakeIcon();

    public TrayApp()
    {
        _settings = AppSettings.Load();
        _overlay = new OverlayForm(() => _settings);
        _overlay.VideoSizeLearned += (w, h) =>
        {
            int g = Gcd(w, h);
            int aw = w / g, ah = h / g;
            if (aw == _settings.AspectW && ah == _settings.AspectH) return;
            _settings.AspectW = aw;
            _settings.AspectH = ah;
            _settings.Save();
            if (_settings.LockAspect && _overlay.Visible) _overlay.Bounds = Placement.OverlayBounds(_settings);
        };

        var menu = new ContextMenuStrip();
        menu.Items.Add("Show front door now", null, (_, _) => _overlay.Ring(fromDoorbell: false));
        menu.Items.Add("Set position...", null, (_, _) => SetPosition());
        menu.Items.Add("Settings...", null, (_, _) => OpenSettings());
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("Exit", null, (_, _) => ExitApp());

        _tray = new NotifyIcon
        {
            Icon = AppIcon,
            Text = "Doorbell Overlay",
            ContextMenuStrip = menu,
            Visible = true
        };
        _tray.DoubleClick += (_, _) => _overlay.Ring(fromDoorbell: false);

        _ = StartAsync();
    }

    async Task StartAsync()
    {
        try { await _overlay.InitAsync(); }
        catch (Exception ex)
        {
            MessageBox.Show("Couldn't start the video view (Microsoft Edge WebView2).\n\n" + ex.Message,
                "Doorbell Overlay", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }

        if (string.IsNullOrEmpty(_settings.Token)) OpenSettings();
        else StartHa();
    }

    void StartHa()
    {
        _haCts?.Cancel();
        _ha?.Dispose();
        _ha = null;
        _overlay.SetClient(null);
        if (string.IsNullOrEmpty(_settings.Token)) { SetStatus("No access token - open Settings"); return; }

        var ha = new HaClient(_settings.HaUrl, _settings.Token);
        _ha = ha;
        _overlay.SetClient(ha);
        var cts = new CancellationTokenSource();
        _haCts = cts;
        ha.StatusChanged += s => _overlay.BeginInvoke(() => SetStatus(s));
        var chime = _settings.ChimeEntity;
        _ = Task.Run(() => ha.RunAsync(new[] { chime }, (entity, _) =>
        {
            if (entity == chime) _overlay.BeginInvoke(() => _overlay.Ring(fromDoorbell: true));
        }, cts.Token));
    }

    void SetStatus(string s)
    {
        _status = s;
        var text = "Doorbell Overlay - " + s;
        _tray.Text = text.Length > 63 ? text[..63] : text;
        if (s.StartsWith("Token rejected"))
            _tray.ShowBalloonTip(5000, "Doorbell Overlay", "Home Assistant rejected the access token. Open Settings to fix it.", ToolTipIcon.Warning);
    }

    void OpenSettings()
    {
        if (_settingsForm is not null) { _settingsForm.Activate(); return; }
        using var f = new SettingsForm(_settings, _status);
        _settingsForm = f;
        f.TestOverlayRequested += preview =>
        {
            var saved = _settings;
            _settings = preview;      // show it with the unsaved position/size
            _overlay.HideOverlay();
            _overlay.Ring(fromDoorbell: false);
            _settings = saved;
        };
        var result = f.ShowDialog();
        _settingsForm = null;
        if (result != DialogResult.OK) return;

        bool reconnect = f.Result.HaUrl != _settings.HaUrl
                         || f.Result.TokenProtected != _settings.TokenProtected
                         || f.Result.ChimeEntity != _settings.ChimeEntity
                         || _ha is null;
        _settings = f.Result;
        _settings.Save();
        try { AppSettings.StartWithWindows = f.StartWithWindowsChecked; } catch { }
        if (reconnect) StartHa();
    }

    void SetPosition()
    {
        _overlay.HideOverlay();
        using var frame = new PositionForm(Placement.OverlayBounds(_settings), Placement.Ratio(_settings));
        if (frame.ShowDialog() != DialogResult.OK) return;
        Placement.StoreBounds(_settings, frame.Result);
        _settings.Save();
    }

    void ExitApp()
    {
        _haCts?.Cancel();
        _ha?.Dispose();
        _tray.Visible = false;
        _tray.Dispose();
        _overlay.Dispose();
        ExitThread();
    }

    static int Gcd(int a, int b) { while (b != 0) (a, b) = (b, a % b); return Math.Max(1, a); }

    static Icon MakeIcon()
    {
        using var bmp = new Bitmap(32, 32);
        using (var g = Graphics.FromImage(bmp))
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.Clear(Color.Transparent);
            using var body = new SolidBrush(Color.FromArgb(32, 36, 44));
            using var path = new GraphicsPath();
            path.AddArc(4, 1, 10, 10, 180, 90);
            path.AddArc(18, 1, 10, 10, 270, 90);
            path.AddArc(18, 21, 10, 10, 0, 90);
            path.AddArc(4, 21, 10, 10, 90, 90);
            path.CloseFigure();
            g.FillPath(body, path);
            using var ring = new Pen(Color.FromArgb(79, 195, 247), 2.5f);
            g.DrawEllipse(ring, 9, 13, 14, 14);
            using var cam = new SolidBrush(Color.FromArgb(79, 195, 247));
            g.FillEllipse(cam, 14, 4, 4, 4);
            using var dot = new SolidBrush(Color.White);
            g.FillEllipse(dot, 13, 17, 6, 6);
        }
        return Icon.FromHandle(bmp.GetHicon());
    }
}
