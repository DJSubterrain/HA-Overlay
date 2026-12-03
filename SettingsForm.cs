using System.Diagnostics;

namespace DoorbellOverlay;

public sealed class SettingsForm : Form
{
    readonly AppSettings _work;
    readonly bool _hadToken;

    readonly TextBox _url = new() { Width = 300 };
    readonly TextBox _token = new() { Width = 300, UseSystemPasswordChar = true };
    readonly Label _status = new() { AutoSize = true, ForeColor = Color.DimGray, MaximumSize = new Size(330, 0) };
    readonly ComboBox _chime = new() { Width = 300, DropDownStyle = ComboBoxStyle.DropDown };
    readonly ComboBox _camera = new() { Width = 300, DropDownStyle = ComboBoxStyle.DropDown };
    readonly TextBox _title = new() { Width = 300 };
    readonly ComboBox _monitor = new() { Width = 300, DropDownStyle = ComboBoxStyle.DropDownList };
    readonly Label _placeInfo = new() { AutoSize = true, ForeColor = Color.DimGray };
    readonly NumericUpDown _seconds = new() { Minimum = 5, Maximum = 600, Width = 70 };
    readonly CheckBox _sound = new() { Text = "Play a chime on this PC when the doorbell rings", AutoSize = true };
    readonly CheckBox _audio = new() { Text = "Start with the doorbell's sound on", AutoSize = true };
    readonly CheckBox _lock = new() { Text = "Keep the camera's shape when resizing", AutoSize = true };
    readonly CheckBox _startup = new() { Text = "Start with Windows", AutoSize = true };

    public event Action<AppSettings>? TestOverlayRequested;

    public SettingsForm(AppSettings current, string connectionStatus)
    {
        _work = current.Clone();
        _hadToken = !string.IsNullOrEmpty(current.Token);

        Text = "Doorbell Overlay - Settings";
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        MinimizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        AutoSize = true;
        AutoSizeMode = AutoSizeMode.GrowAndShrink;
        Font = new Font("Segoe UI", 9.5f);
        Padding = new Padding(14);
        ShowIcon = true;
        Icon = TrayApp.AppIcon;

        var grid = new TableLayoutPanel { ColumnCount = 2, AutoSize = true, Dock = DockStyle.Fill };
        grid.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        grid.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));

        void Header(string text)
        {
            var l = new Label { Text = text, AutoSize = true, Font = new Font(Font, FontStyle.Bold), Margin = new Padding(0, 12, 0, 4) };
            grid.Controls.Add(l);
            grid.SetColumnSpan(l, 2);
        }
        void Row(string label, Control c)
        {
            grid.Controls.Add(new Label { Text = label, AutoSize = true, Anchor = AnchorStyles.Left, Margin = new Padding(0, 6, 10, 0) });
            grid.Controls.Add(c);
        }
        void Full(Control c) { grid.Controls.Add(c); grid.SetColumnSpan(c, 2); }

        // ---- Home Assistant
        Header("Home Assistant");
        Row("Address", _url);
        Row("Access token", _token);
        var tokenHelp = new LinkLabel
        {
            Text = "Create a long-lived access token in Home Assistant (your profile > Security)",
            AutoSize = true,
            Margin = new Padding(0, 2, 0, 4)
        };
        tokenHelp.LinkClicked += (_, _) => OpenUrl(_url.Text.TrimEnd('/') + "/profile/security");
        grid.Controls.Add(new Label());
        grid.Controls.Add(tokenHelp);

        var test = new Button { Text = "Test connection", AutoSize = true };
        test.Click += async (_, _) => await TestConnectionAsync();
        var testRow = new FlowLayoutPanel { AutoSize = true, WrapContents = false, Margin = new Padding(0) };
        testRow.Controls.Add(test);
        testRow.Controls.Add(_status);
        _status.Margin = new Padding(8, 7, 0, 0);
        grid.Controls.Add(new Label());
        grid.Controls.Add(testRow);

        // ---- Doorbell
        Header("Doorbell");
        Row("Doorbell press", _chime);
        Row("Camera", _camera);
        Row("Title", _title);

        // ---- Where it appears
        Header("Where it appears");
        Row("Monitor", _monitor);
        var position = new Button { Text = "Set position...", AutoSize = true };
        var reset = new Button { Text = "Bottom-right corner", AutoSize = true };
        var identify = new Button { Text = "Identify monitors", AutoSize = true };
        position.Click += (_, _) => SetPosition();
        reset.Click += (_, _) =>
        {
            _work.OffsetX = -1; _work.OffsetY = -1;
            UpdatePlaceInfo();
        };
        identify.Click += (_, _) => IdentifyForm.ShowAll();
        var posRow = new FlowLayoutPanel { AutoSize = true, WrapContents = false, Margin = new Padding(0) };
        posRow.Controls.AddRange(new Control[] { position, reset, identify });
        grid.Controls.Add(new Label());
        grid.Controls.Add(posRow);
        grid.Controls.Add(new Label());
        grid.Controls.Add(_placeInfo);
        grid.Controls.Add(new Label());
        grid.Controls.Add(_lock);

        // ---- Behaviour
        Header("Behaviour");
        var secRow = new FlowLayoutPanel { AutoSize = true, WrapContents = false, Margin = new Padding(0) };
        secRow.Controls.Add(_seconds);
        secRow.Controls.Add(new Label { Text = "seconds (pauses while the mouse is over it)", AutoSize = true, Margin = new Padding(6, 6, 0, 0) });
        Row("Show for", secRow);
        Full(_sound);
        Full(_audio);
        Full(_startup);

        // ---- Buttons
        var buttons = new FlowLayoutPanel { AutoSize = true, FlowDirection = FlowDirection.RightToLeft, Dock = DockStyle.Bottom, Margin = new Padding(0, 16, 0, 0) };
        var save = new Button { Text = "Save", AutoSize = true, DialogResult = DialogResult.OK };
        var cancel = new Button { Text = "Cancel", AutoSize = true, DialogResult = DialogResult.Cancel };
        var testOverlay = new Button { Text = "Test overlay", AutoSize = true };
        testOverlay.Click += (_, _) => { Collect(); TestOverlayRequested?.Invoke(_work); };
        buttons.Controls.AddRange(new Control[] { cancel, save, testOverlay });
        Full(buttons);
        AcceptButton = save;
        CancelButton = cancel;
        save.Click += (_, _) => Collect();

        Controls.Add(grid);

        // ---- Values
        _url.Text = _work.HaUrl;
        _token.PlaceholderText = _hadToken ? "(saved - leave blank to keep it)" : "paste the token here";
        _chime.Text = _work.ChimeEntity;
        _camera.Text = _work.CameraEntity;
        _title.Text = _work.Title;
        _seconds.Value = Math.Clamp(_work.ShowSeconds, 5, 600);
        _sound.Checked = _work.PlaySound;
        _audio.Checked = _work.StreamAudio;
        _startup.Checked = AppSettings.StartWithWindows;
        _lock.Checked = _work.LockAspect;
        _lock.CheckedChanged += (_, _) => { _work.LockAspect = _lock.Checked; UpdatePlaceInfo(); };
        _status.Text = connectionStatus;

        foreach (var s in Screen.AllScreens) _monitor.Items.Add(new MonitorItem(s));
        var selected = Placement.ResolveScreen(_work);
        _monitor.SelectedItem = _monitor.Items.Cast<MonitorItem>().First(i => i.Screen.DeviceName == selected.DeviceName);
        _monitor.SelectedIndexChanged += (_, _) =>
        {
            if (_monitor.SelectedItem is MonitorItem mi && mi.Screen.DeviceName != _work.MonitorDevice)
            {
                // New monitor: start from its bottom-right corner.
                _work.MonitorDevice = mi.Screen.DeviceName;
                _work.OffsetX = -1; _work.OffsetY = -1;
                UpdatePlaceInfo();
            }
        };
        if (string.IsNullOrEmpty(_work.MonitorDevice)) _work.MonitorDevice = selected.DeviceName;
        UpdatePlaceInfo();
    }

    public AppSettings Result => _work;
    public bool StartWithWindowsChecked => _startup.Checked;

    void Collect()
    {
        _work.HaUrl = _url.Text.Trim().TrimEnd('/');
        if (!string.IsNullOrWhiteSpace(_token.Text)) _work.Token = _token.Text.Trim();
        _work.ChimeEntity = _chime.Text.Trim();
        _work.CameraEntity = _camera.Text.Trim();
        _work.Title = string.IsNullOrWhiteSpace(_title.Text) ? "Front Door" : _title.Text.Trim();
        _work.ShowSeconds = (int)_seconds.Value;
        _work.PlaySound = _sound.Checked;
        _work.StreamAudio = _audio.Checked;
        _work.LockAspect = _lock.Checked;
    }

    void UpdatePlaceInfo()
    {
        var r = Placement.OverlayBounds(_work);
        var where = _work.OffsetX < 0 ? "bottom-right corner" : "custom position";
        _placeInfo.Text = $"{r.Width} x {r.Height}, {where} (camera shape {_work.AspectW}:{_work.AspectH})";
    }

    void SetPosition()
    {
        Collect();
        using var frame = new PositionForm(Placement.OverlayBounds(_work), Placement.Ratio(_work));
        Hide();
        try
        {
            if (frame.ShowDialog() == DialogResult.OK)
            {
                Placement.StoreBounds(_work, frame.Result);
                _monitor.SelectedItem = _monitor.Items.Cast<MonitorItem>()
                    .FirstOrDefault(i => i.Screen.DeviceName == _work.MonitorDevice) ?? _monitor.SelectedItem;
                UpdatePlaceInfo();
            }
        }
        finally { Show(); Activate(); }
    }

    async Task TestConnectionAsync()
    {
        var token = string.IsNullOrWhiteSpace(_token.Text) ? _work.Token : _token.Text.Trim();
        if (string.IsNullOrEmpty(token)) { _status.ForeColor = Color.Firebrick; _status.Text = "Enter a token first."; return; }
        _status.ForeColor = Color.DimGray;
        _status.Text = "Connecting...";
        try
        {
            var ids = await HaClient.TestAsync(_url.Text.Trim(), token);
            Fill(_chime, ids.Where(i => i.StartsWith("event.")));
            Fill(_camera, ids.Where(i => i.StartsWith("camera.")));
            _status.ForeColor = Color.SeaGreen;
            _status.Text = $"Connected ({ids.Count} entities).";
        }
        catch (Exception ex)
        {
            _status.ForeColor = Color.Firebrick;
            _status.Text = "Failed: " + ex.Message;
        }
    }

    static void Fill(ComboBox box, IEnumerable<string> items)
    {
        var text = box.Text;
        box.Items.Clear();
        box.Items.AddRange(items.Cast<object>().ToArray());
        box.Text = text;
    }

    static void OpenUrl(string url)
    {
        try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); } catch { }
    }

    sealed record MonitorItem(Screen Screen)
    {
        public override string ToString() => Placement.Describe(Screen);
    }
}
