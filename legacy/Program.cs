namespace DoorbellOverlay;

static class Program
{
    [STAThread]
    static void Main()
    {
        using var mutex = new Mutex(true, @"Local\DoorbellOverlay_SingleInstance", out bool created);
        if (!created)
        {
            MessageBox.Show("Doorbell Overlay is already running. Look for its icon in the system tray.",
                "Doorbell Overlay", MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }

        ApplicationConfiguration.Initialize();
        Application.Run(new TrayApp());
    }
}
