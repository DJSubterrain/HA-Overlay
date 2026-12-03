using System.Runtime.InteropServices;

namespace DoorbellOverlay;

public static class Placement
{
    public const int Margin = 24;

    public static Screen ResolveScreen(AppSettings s) =>
        Screen.AllScreens.FirstOrDefault(x => x.DeviceName == s.MonitorDevice) ?? Screen.PrimaryScreen!;

    public static Rectangle OverlayBounds(AppSettings s)
    {
        var wa = ResolveScreen(s).WorkingArea;
        int w = Math.Clamp(s.Width, 160, wa.Width);
        int h = Math.Clamp(s.Height, 120, wa.Height);
        if (s.LockAspect && s.AspectW > 0 && s.AspectH > 0)
        {
            h = (int)Math.Round(w * (double)s.AspectH / s.AspectW);
            if (h > wa.Height) { h = wa.Height; w = (int)Math.Round(h * (double)s.AspectW / s.AspectH); }
        }
        int x = s.OffsetX < 0 ? wa.Right - w - Margin : wa.Left + s.OffsetX;
        int y = s.OffsetY < 0 ? wa.Bottom - h - Margin : wa.Top + s.OffsetY;
        x = Math.Clamp(x, wa.Left, wa.Right - w);
        y = Math.Clamp(y, wa.Top, wa.Bottom - h);
        return new Rectangle(x, y, w, h);
    }

    /// <summary>Store a rectangle (screen coordinates) into the settings, relative to the monitor it sits on.</summary>
    public static void StoreBounds(AppSettings s, Rectangle r)
    {
        var screen = Screen.FromRectangle(r);
        var wa = screen.WorkingArea;
        s.MonitorDevice = screen.DeviceName;
        s.Width = Math.Min(r.Width, wa.Width);
        s.Height = Math.Min(r.Height, wa.Height);
        s.OffsetX = Math.Clamp(r.Left - wa.Left, 0, wa.Width - s.Width);
        s.OffsetY = Math.Clamp(r.Top - wa.Top, 0, wa.Height - s.Height);
    }

    /// <summary>Height-to-width ratio to lock the frame to, or null when not locked.</summary>
    public static double? Ratio(AppSettings s) =>
        s.LockAspect && s.AspectW > 0 && s.AspectH > 0 ? (double)s.AspectH / s.AspectW : null;

    public static string Describe(Screen s)
    {
        int index = Array.IndexOf(Screen.AllScreens, s) + 1;
        string name = FriendlyName(s.DeviceName);
        string main = s.Primary ? " (main)" : "";
        return $"Display {index}: {name} - {s.Bounds.Width}x{s.Bounds.Height}{main}";
    }

    public static int IndexOf(Screen s) => Array.IndexOf(Screen.AllScreens, s) + 1;

    // ---- Monitor model name via EnumDisplayDevices ----
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct DISPLAY_DEVICE
    {
        public int cb;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string DeviceName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceString;
        public int StateFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceID;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceKey;
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern bool EnumDisplayDevices(string? lpDevice, uint iDevNum, ref DISPLAY_DEVICE lpDisplayDevice, uint dwFlags);

    static string FriendlyName(string deviceName)
    {
        try
        {
            var d = new DISPLAY_DEVICE { cb = Marshal.SizeOf<DISPLAY_DEVICE>() };
            if (EnumDisplayDevices(deviceName, 0, ref d, 0) && !string.IsNullOrWhiteSpace(d.DeviceString))
                return d.DeviceString.Trim();
        }
        catch { }
        return deviceName.Replace(@"\\.\", "");
    }
}
