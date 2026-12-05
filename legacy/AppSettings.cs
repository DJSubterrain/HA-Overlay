using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Win32;

namespace DoorbellOverlay;

public sealed class AppSettings
{
#if SHAREABLE
    public string HaUrl { get; set; } = "http://homeassistant.local:8123";
    public string ChimeEntity { get; set; } = "";
    public string CameraEntity { get; set; } = "";
#else
    public string HaUrl { get; set; } = "http://192.168.1.100:8123";
    public string ChimeEntity { get; set; } = "event.front_door_chime";
    public string CameraEntity { get; set; } = "camera.front_door_front_door";
#endif
    public string TokenProtected { get; set; } = "";
    public string Title { get; set; } = "Front Door";

    // Where the overlay appears: a monitor, plus an offset inside that monitor's working area.
    // OffsetX/OffsetY of -1 means "bottom-right corner".
    public string MonitorDevice { get; set; } = "";
    public int OffsetX { get; set; } = -1;
    public int OffsetY { get; set; } = -1;
    public int Width { get; set; } = 360;
    public int Height { get; set; } = 480;

    // Camera shape (learned from the live stream). LockAspect keeps the overlay in proportion.
    public int AspectW { get; set; } = 3;
    public int AspectH { get; set; } = 4;
    public bool LockAspect { get; set; } = true;

    public int ShowSeconds { get; set; } = 60;
    public bool PlaySound { get; set; } = true;
    public bool StreamAudio { get; set; } = false;

    [JsonIgnore]
    public string Token
    {
        get
        {
            if (string.IsNullOrEmpty(TokenProtected)) return "";
            try
            {
                var bytes = ProtectedData.Unprotect(Convert.FromBase64String(TokenProtected), null, DataProtectionScope.CurrentUser);
                return Encoding.UTF8.GetString(bytes);
            }
            catch { return ""; }
        }
        set
        {
            TokenProtected = string.IsNullOrEmpty(value)
                ? ""
                : Convert.ToBase64String(ProtectedData.Protect(Encoding.UTF8.GetBytes(value), null, DataProtectionScope.CurrentUser));
        }
    }

    public static string Folder =>
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "DoorbellOverlay");

    static string FilePath => Path.Combine(Folder, "settings.json");

    static readonly JsonSerializerOptions JsonOpts = new() { WriteIndented = true };

    public static AppSettings Load()
    {
        try
        {
            if (File.Exists(FilePath))
                return JsonSerializer.Deserialize<AppSettings>(File.ReadAllText(FilePath), JsonOpts) ?? new AppSettings();
        }
        catch { }
        return new AppSettings();
    }

    public void Save()
    {
        Directory.CreateDirectory(Folder);
        File.WriteAllText(FilePath, JsonSerializer.Serialize(this, JsonOpts));
    }

    public AppSettings Clone() =>
        JsonSerializer.Deserialize<AppSettings>(JsonSerializer.Serialize(this, JsonOpts), JsonOpts)!;

    // ---- Start with Windows (per-user Run key) ----
    const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    const string RunName = "DoorbellOverlay";

    public static bool StartWithWindows
    {
        get
        {
            using var k = Registry.CurrentUser.OpenSubKey(RunKey);
            return k?.GetValue(RunName) is string;
        }
        set
        {
            using var k = Registry.CurrentUser.CreateSubKey(RunKey);
            if (value) k.SetValue(RunName, $"\"{Environment.ProcessPath}\"");
            else k.DeleteValue(RunName, false);
        }
    }
}
