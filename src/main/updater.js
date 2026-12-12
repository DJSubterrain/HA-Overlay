'use strict';
const fs = require('fs');
const path = require('path');
const { app, shell, Notification } = require('electron');
const { EventEmitter } = require('events');

const REPO = 'DJSubterrain/HA-Overlay';
const RELEASES_URL = `https://github.com/${REPO}/releases/latest`;
const HOUR = 60 * 60 * 1000;
/** The check periods Settings offers, in hours. */
const EVERY_HOURS = [1, 3, 6, 12, 24, 168];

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
/** Installed by the setup program: its uninstaller sits next to the exe. */
function installedWithSetup() {
  if (process.env.PORTABLE_EXECUTABLE_DIR) return false;
  try {
    return fs.existsSync(path.join(path.dirname(process.execPath), `Uninstall ${app.getName()}.exe`));
  } catch {
    return false;
  }
}

class Updater extends EventEmitter {
  constructor() {
    super();
    this.state = { status: 'idle', version: null, progress: 0, message: '', canInstall: false };
    this.auto = null;
    this.timer = null;
    this.notifiedFor = null;
    this.policy = 'notify';        // auto | notify | manual | off
    this.everyMs = 6 * HOUR;       // how often to check, from Settings
    this.isBusy = () => false;     // set by main: true while the overlay is showing
    this.lastCheck = () => 0;      // set by main: when the last automatic check ran (saved between runs)
    this.onChecked = () => {};     // set by main: remember when a check ran
  }

  /** How updates are handled, and how often to look (hours), from Settings. */
  setPolicy(policy, everyHours) {
    this.policy = ['auto', 'notify', 'manual', 'off'].includes(policy) ? policy : 'notify';
    const h = Number(everyHours);
    this.everyMs = (EVERY_HOURS.includes(h) ? h : 6) * HOUR;
    this.schedule(this.policy !== 'off');
  }

  /** Whether this copy installs updates itself (not just the platform's ability). */
  get installsInApp() {
    return this.mode === 'auto' && this.policy !== 'manual';
  }

  get mode() {
    if (!app.isPackaged) return 'manual';
    // Only the installed copy can update itself: the portable exe and the zip (a plain folder)
    // can't run an installer – often blocked on work PCs anyway – so they say there's a new version.
    if (process.platform === 'win32') return installedWithSetup() ? 'auto' : 'manual';
    if (process.platform === 'linux' && process.env.APPIMAGE) return 'auto';
    return 'manual';
  }

  set(patch) {
    this.state = { ...this.state, ...patch, canInstall: this.installsInApp };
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
    autoUpdater.on('update-downloaded', (i) => {
      this.set({ status: 'ready', version: i.version, progress: 100 });
      if (this.policy === 'auto') this.installWhenIdle();
    });
    autoUpdater.on('error', (e) => this.set({ status: 'error', message: shortErr(e) }));
  }

  /**
   * Check whenever the chosen period has passed since the last check. The time of the last
   * check is kept between runs, so a daily or weekly check doesn't happen every time the
   * computer starts. Looks every 10 minutes, which also catches up after sleep.
   */
  schedule(enabled) {
    clearInterval(this.timer);
    clearTimeout(this.firstTimer);
    this.timer = null;
    if (!enabled) return;
    const due = () => {
      const last = Number(this.lastCheck()) || 0;
      if (Date.now() - last >= this.everyMs || last > Date.now()) this.check().catch(() => {});
    };
    this.firstTimer = setTimeout(due, 15000);
    this.timer = setInterval(due, 10 * 60 * 1000);
  }

  async check() {
    if (['checking', 'downloading', 'ready'].includes(this.state.status)) return this.state;
    this.onChecked(Date.now());
    if (this.auto && this.policy !== 'manual') {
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

  /** "Check for updates" from the tray: always says what it found. */
  async checkFromTray() {
    this.notifiedFor = null; // show the notification again even if we already did for this version
    const st = await this.check();
    if (st.status === 'none') {
      this.notify('HA Overlay is up to date', `You have the latest version (${app.getVersion()}).`);
    } else if (st.status === 'error') {
      this.notify('Couldn’t check for updates', st.message || 'Try again later.');
    } else if (['downloading', 'ready'].includes(st.status)) {
      this.emit('openSettings');
    }
    return st;
  }

  notify(title, body) {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title, body });
    n.on('click', () => this.emit('openSettings'));
    this.notification = n;
    n.show();
  }

  found(version) {
    this.set({ status: 'available', version, message: '' });
    // Auto-update: download quietly, install when the overlay isn't showing.
    if (this.policy === 'auto' && this.installsInApp) {
      this.download().catch(() => {});
      return;
    }
    if (this.notifiedFor !== version && Notification.isSupported()) {
      this.notifiedFor = version;
      const n = new Notification({
        title: 'HA Overlay update available',
        body: `Version ${version} is available. Click to open the update settings.`,
      });
      // Clicking always opens Settings › About, where Install / Download is.
      n.on('click', () => this.emit('openSettings'));
      // Keep a reference: a notification that's been garbage-collected loses its click.
      this.notification = n;
      n.show();
    }
  }

  async download() {
    if (!this.auto || this.state.status !== 'available') return;
    this.set({ status: 'downloading', progress: 0 });
    try {
      await this.auto.downloadUpdate();
    } catch (e) {
      this.set({ status: 'error', message: shortErr(e) });
    }
  }

  /** Install a downloaded update once nothing is on screen (checks every minute). */
  installWhenIdle() {
    clearInterval(this.idleTimer);
    const go = () => {
      if (this.isBusy()) return;
      clearInterval(this.idleTimer);
      this.auto.quitAndInstall(true, true); // silent install, then start again
    };
    this.idleTimer = setInterval(go, 60 * 1000);
    setTimeout(go, 5000);
  }

  /** Download (if needed) and install; manual mode opens the release page instead. */
  async install() {
    if (!this.installsInApp) {
      this.openDownloads();
      return;
    }
    if (this.state.status === 'ready') {
      this.auto.quitAndInstall(false, true);
      return;
    }
    if (this.state.status !== 'available') return;
    await this.download();
    // The user asked, so install straight away once it's downloaded.
    if (this.state.status === 'ready') this.auto.quitAndInstall(false, true);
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

module.exports = { Updater, newer, EVERY_HOURS };
