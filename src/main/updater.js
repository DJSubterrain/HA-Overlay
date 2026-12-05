'use strict';
const { app, shell, Notification } = require('electron');
const { EventEmitter } = require('events');

const REPO = 'DJSubterrain/HA-Overlay';
const RELEASES_URL = `https://github.com/${REPO}/releases/latest`;

/**
 * Checks GitHub Releases for a newer version.
 *
 * Installs it in place where the platform allows: the Windows installer (NSIS) build and
 * the Linux AppImage. Elsewhere (macOS – self-updating needs a paid Apple signature –,
 * the Windows portable exe, the .deb, and running from source) it says an update is
 * available and opens the download page.
 *
 * Events: 'state' ({ status, version, progress, message, canInstall })
 *   status: idle | checking | none | available | downloading | ready | error
 */
class Updater extends EventEmitter {
  constructor() {
    super();
    this.state = { status: 'idle', version: null, progress: 0, message: '', canInstall: false };
    this.auto = null;
    this.timer = null;
    this.notifiedFor = null;
  }

  get mode() {
    if (!app.isPackaged) return 'manual';
    if (process.platform === 'win32' && !process.env.PORTABLE_EXECUTABLE_DIR) return 'auto';
    if (process.platform === 'linux' && process.env.APPIMAGE) return 'auto';
    return 'manual';
  }

  set(patch) {
    this.state = { ...this.state, ...patch, canInstall: this.mode === 'auto' };
    this.emit('state', this.state);
  }

  init() {
    if (this.mode !== 'auto') return;
    // Loaded lazily so running from source never needs it.
    const { autoUpdater } = require('electron-updater');
    this.auto = autoUpdater;
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.allowPrerelease = false;
    autoUpdater.on('checking-for-update', () => this.set({ status: 'checking', message: '' }));
    autoUpdater.on('update-not-available', () => this.set({ status: 'none', message: '' }));
    autoUpdater.on('update-available', (i) => this.found(i.version));
    autoUpdater.on('download-progress', (p) => this.set({ status: 'downloading', progress: Math.round(p.percent || 0) }));
    autoUpdater.on('update-downloaded', (i) => this.set({ status: 'ready', version: i.version, progress: 100 }));
    autoUpdater.on('error', (e) => this.set({ status: 'error', message: shortErr(e) }));
  }

  /** Check now, then every 6 hours while enabled. */
  schedule(enabled) {
    clearInterval(this.timer);
    this.timer = null;
    if (!enabled) return;
    setTimeout(() => this.check().catch(() => {}), 15000);
    this.timer = setInterval(() => this.check().catch(() => {}), 6 * 60 * 60 * 1000);
  }

  async check() {
    if (['checking', 'downloading', 'ready'].includes(this.state.status)) return this.state;
    if (this.auto) {
      try {
        await this.auto.checkForUpdates();
      } catch (e) {
        this.set({ status: 'error', message: shortErr(e) });
      }
      return this.state;
    }
    this.set({ status: 'checking', message: '' });
    try {
      const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'HA-Overlay' },
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
      const rel = await res.json();
      const latest = String(rel.tag_name || '').replace(/^v/i, '');
      if (latest && newer(latest, app.getVersion())) this.found(latest);
      else this.set({ status: 'none', message: '' });
    } catch (e) {
      this.set({ status: 'error', message: shortErr(e) });
    }
    return this.state;
  }

  found(version) {
    this.set({ status: 'available', version, message: '' });
    if (this.notifiedFor !== version && Notification.isSupported()) {
      this.notifiedFor = version;
      const n = new Notification({
        title: 'HA Overlay update available',
        body: this.mode === 'auto'
          ? `Version ${version} is ready to install – open Settings › About, or use the tray menu.`
          : `Version ${version} is out. Click to open the download page.`,
      });
      n.on('click', () => (this.mode === 'auto' ? this.emit('openSettings') : this.openDownloads()));
      n.show();
    }
  }

  /** Download (if needed) and install; manual mode opens the release page instead. */
  async install() {
    if (!this.auto) {
      this.openDownloads();
      return;
    }
    if (this.state.status === 'ready') {
      this.auto.quitAndInstall(false, true);
      return;
    }
    if (this.state.status !== 'available') return;
    this.set({ status: 'downloading', progress: 0 });
    try {
      await this.auto.downloadUpdate();
      // 'update-downloaded' moves us to 'ready'; install straight away since the user asked.
      this.auto.quitAndInstall(false, true);
    } catch (e) {
      this.set({ status: 'error', message: shortErr(e) });
    }
  }

  openDownloads() {
    shell.openExternal(RELEASES_URL);
  }
}

function parse(v) {
  return String(v).split('-')[0].split('.').map((n) => parseInt(n, 10) || 0);
}

function newer(a, b) {
  const x = parse(a), y = parse(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  }
  return false;
}

function shortErr(e) {
  const m = String((e && e.message) || e);
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|network|fetch failed|timeout/i.test(m)) return 'Couldn’t reach GitHub';
  return m.split('\n')[0].slice(0, 160);
}

module.exports = { Updater, newer };
