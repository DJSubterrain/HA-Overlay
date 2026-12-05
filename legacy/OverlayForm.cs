using System.Media;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace DoorbellOverlay;

/// <summary>
/// The picture-in-picture window. Hidden until the doorbell rings; then shows the live
/// camera on top of everything without taking focus, and hides itself after a countdown.
/// </summary>
public sealed class OverlayForm : Form
{
    readonly WebView2 _web = new() { Dock = DockStyle.Fill };
    readonly System.Windows.Forms.Timer _timer = new() { Interval = 1000 };
    Func<AppSettings> _settings;
    HaClient? _ha;

    int _gen;
    int _remaining;
    bool _hover;
    bool _ready;

    // current WebRTC session
    int? _subscriptionId;
    string? _sessionId;
    readonly List<JsonNode> _queuedCandidates = new();

    public OverlayForm(Func<AppSettings> settings)
    {
        _settings = settings;
        Text = "Doorbell Overlay";
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        TopMost = true;
        StartPosition = FormStartPosition.Manual;
        BackColor = Color.Black;
        Controls.Add(_web);
        _timer.Tick += (_, _) => Tick();
    }

    public void SetClient(HaClient? client) => _ha = client;

    /// <summary>Raised with the live stream's real width and height.</summary>
    public event Action<int, int>? VideoSizeLearned;

    protected override bool ShowWithoutActivation => true;

    protected override CreateParams CreateParams
    {
        get
        {
            const int WS_EX_TOOLWINDOW = 0x80, WS_EX_TOPMOST = 0x8, WS_EX_NOACTIVATE = 0x08000000;
            var cp = base.CreateParams;
            cp.ExStyle |= WS_EX_TOOLWINDOW | WS_EX_TOPMOST | WS_EX_NOACTIVATE;
            return cp;
        }
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        // Rounded corners on Windows 11.
        int pref = 2; // DWMWCP_ROUND
        try { DwmSetWindowAttribute(Handle, 33, ref pref, sizeof(int)); } catch { }
    }

    /// <summary>Loads WebView2 once at startup (off-screen) so the overlay can appear instantly later.</summary>
    public async Task InitAsync()
    {
        Bounds = new Rectangle(-32000, -32000, 320, 240);
        Show();
        try
        {
            var dataDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "DoorbellOverlay", "WebView2");
            var env = await CoreWebView2Environment.CreateAsync(null, dataDir,
                new CoreWebView2EnvironmentOptions("--autoplay-policy=no-user-gesture-required"));
            await _web.EnsureCoreWebView2Async(env);
            var s = _web.CoreWebView2.Settings;
            s.AreDefaultContextMenusEnabled = false;
            s.AreDevToolsEnabled = false;
            s.IsZoomControlEnabled = false;
            s.IsStatusBarEnabled = false;
            s.AreBrowserAcceleratorKeysEnabled = false;
            _web.CoreWebView2.WebMessageReceived += OnWebMessage;

            var loaded = new TaskCompletionSource();
            _web.CoreWebView2.NavigationCompleted += (_, _) => loaded.TrySetResult();
            _web.CoreWebView2.NavigateToString(LoadPage());
            await Task.WhenAny(loaded.Task, Task.Delay(10000));
            _ready = true;
        }
        finally
        {
            Hide();
        }
    }

    static string LoadPage()
    {
        using var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("overlay.html")!;
        using var reader = new StreamReader(stream);
        return reader.ReadToEnd();
    }

    // ------------------------------------------------------------------ show / hide

    public void Ring(bool fromDoorbell)
    {
        var s = _settings();
        if (fromDoorbell && s.PlaySound) PlayChime();

        _remaining = Math.Max(5, s.ShowSeconds);
        if (Visible)
        {
            // Rung again while showing: just restart the countdown.
            BringToTop();
            Post(new { type = "countdown", remaining = _remaining, paused = _hover });
            return;
        }

        if (!_ready)
        {
            MessageBox.Show("The overlay is still starting up. Try again in a moment.", "Doorbell Overlay");
            return;
        }

        Bounds = Placement.OverlayBounds(s);
        Show();
        BringToTop();
        _gen++;
        _hover = false;
        Post(new { type = "start", gen = _gen, title = s.Title, audio = s.StreamAudio, seconds = _remaining });
        Post(new { type = "countdown", remaining = _remaining, paused = false });
        _timer.Start();
    }

    public void HideOverlay()
    {
        _timer.Stop();
        _gen++;
        Post(new { type = "stop" });
        _ = EndSessionAsync();
        Hide();
    }

    void Tick()
    {
        if (!_hover) _remaining--;
        Post(new { type = "countdown", remaining = _remaining, paused = _hover });
        if (_remaining <= 0) HideOverlay();
    }

    void BringToTop()
    {
        const uint SWP_NOMOVE = 0x2, SWP_NOSIZE = 0x1, SWP_NOACTIVATE = 0x10, SWP_SHOWWINDOW = 0x40;
        SetWindowPos(Handle, new IntPtr(-1), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW);
    }

    static void PlayChime()
    {
        try
        {
            var wav = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "Media", "Windows Notify System Generic.wav");
            if (File.Exists(wav)) new SoundPlayer(wav).Play();
            else SystemSounds.Asterisk.Play();
        }
        catch { }
    }

    // ------------------------------------------------------------------ messages from the page

    async void OnWebMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        JsonElement m;
        try { m = JsonDocument.Parse(e.WebMessageAsJson).RootElement; } catch { return; }
        var type = m.GetProperty("type").GetString();
        int gen = m.TryGetProperty("gen", out var g) && g.ValueKind == JsonValueKind.Number ? g.GetInt32() : 0;
        var camera = _settings().CameraEntity;

        switch (type)
        {
            case "videoSize":
                int vw = m.GetProperty("w").GetInt32(), vh = m.GetProperty("h").GetInt32();
                if (vw >= 160 && vh >= 160) VideoSizeLearned?.Invoke(vw, vh);
                break;

            case "close":
                HideOverlay();
                break;

            case "hover":
                _hover = m.GetProperty("value").GetBoolean();
                Post(new { type = "countdown", remaining = _remaining, paused = _hover });
                break;

            case "getConfig":
                try
                {
                    var ha = _ha ?? throw new InvalidOperationException("not connected to Home Assistant");
                    var cfg = await ha.CallAsync(new JsonObject { ["type"] = "camera/webrtc/get_client_config", ["entity_id"] = camera });
                    Post(new { type = "config", gen, config = cfg });
                }
                catch (Exception ex) { Post(new { type = "noWebRtc", gen, reason = ex.Message }); }
                break;

            case "offer":
                await StartSessionAsync(gen, camera, m.GetProperty("sdp").GetString() ?? "");
                break;

            case "candidate":
                if (gen != _gen) break;
                var cand = JsonNode.Parse(m.GetProperty("candidate").GetRawText())!;
                if (_sessionId is null) _queuedCandidates.Add(cand);
                else _ = SendCandidateAsync(camera, _sessionId, cand);
                break;

            case "snapshot":
                try
                {
                    var ha = _ha ?? throw new InvalidOperationException("not connected to Home Assistant");
                    var (bytes, ct) = await ha.GetCameraSnapshotAsync(camera);
                    Post(new { type = "snapshot", gen, dataUrl = $"data:{ct};base64,{Convert.ToBase64String(bytes)}" });
                }
                catch (Exception ex) { Post(new { type = "snapshotError", gen, reason = ex.Message }); }
                break;
        }
    }

    async Task StartSessionAsync(int gen, string camera, string sdp)
    {
        await EndSessionAsync();
        if (gen != _gen || _ha is null) return;
        _sessionId = null;
        _queuedCandidates.Clear();
        try
        {
            _subscriptionId = await _ha.SubscribeAsync(new JsonObject
            {
                ["type"] = "camera/webrtc/offer",
                ["entity_id"] = camera,
                ["offer"] = sdp
            }, ev => BeginInvoke(() => OnSignal(gen, camera, ev)));
        }
        catch (Exception ex)
        {
            Post(new { type = "noWebRtc", gen, reason = ex.Message });
        }
    }

    void OnSignal(int gen, string camera, JsonElement ev)
    {
        if (gen != _gen) return;
        if (ev.TryGetProperty("type", out var t) && t.GetString() == "session")
        {
            _sessionId = ev.GetProperty("session_id").GetString();
            foreach (var c in _queuedCandidates) _ = SendCandidateAsync(camera, _sessionId!, c);
            _queuedCandidates.Clear();
            return;
        }
        Post(new { type = "signal", gen, @event = ev });
    }

    async Task SendCandidateAsync(string camera, string sessionId, JsonNode candidate)
    {
        try
        {
            if (_ha is null) return;
            await _ha.CallAsync(new JsonObject
            {
                ["type"] = "camera/webrtc/candidate",
                ["entity_id"] = camera,
                ["session_id"] = sessionId,
                ["candidate"] = candidate.DeepClone()
            });
        }
        catch { /* not every camera accepts extra candidates */ }
    }

    async Task EndSessionAsync()
    {
        var id = _subscriptionId;
        _subscriptionId = null;
        _sessionId = null;
        _queuedCandidates.Clear();
        if (id is int sub && _ha is not null) await _ha.UnsubscribeAsync(sub);
    }

    void Post(object message)
    {
        if (!_ready || _web.CoreWebView2 is null) return;
        try { _web.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(message)); } catch { }
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        // Only the tray's Exit really closes it.
        if (e.CloseReason == CloseReason.UserClosing) { e.Cancel = true; HideOverlay(); return; }
        base.OnFormClosing(e);
    }

    [DllImport("user32.dll")]
    static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int x, int y, int cx, int cy, uint flags);

    [DllImport("dwmapi.dll")]
    static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);
}
