'use strict';
const {
  app, BrowserWindow, WebContentsView, Tray, Menu, ipcMain, globalShortcut, screen, nativeImage, shell, nativeTheme, dialog,
  Notification,
} = require('electron');
const path = require('path');
const fs = require('fs');
const store = require('./settings');
const { HaClient } = require('./ha');
const controls = require('./controls');
const { Updater, EVERY_HOURS } = require('./updater');
const sounds = require('./sounds');
const { TimerWatcher } = require('./timers');
const media = require('./media');
const alerts = require('./alerts');
const history = require('./history');
const os = require('os');
const themes = require('./theme');
const wallpapers = require('./wallpapers');

const ASSETS = path.join(__dirname, '..', '..', 'assets');
const RENDERER = path.join(__dirname, '..', 'renderer');
const PRELOAD = path.join(__dirname, '..', 'preload.js');
const isMac = process.platform === 'darwin';
const isLinux = process.platform === 'linux';

const MARGIN = 24;       // gap from the screen edge for corner placement
const SHADOW = 30;       // transparent padding around the card for its shadow
const FRAMES = { none: 0, minimal: 1, accent: 2, glow: 2, gradient: 3, bezel: 8 };
const frameWidth = (s) => FRAMES[s.frameStyle] ?? 1;
const TILE_H = 76, TILE_GAP = 8, GRID_PAD = 10, CTRL_HEAD = 46;

// On Wayland the app runs as a native Wayland app. (2.5.0–2.5.1 could run it through XWayland
// to keep windows on top, but that crashed or misbehaved with some graphics drivers.)
const waylandSession = isLinux && !!process.env.WAYLAND_DISPLAY;

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

let settings = null;
let tray = null;
let overlayWin = null;
let controlsWin = null; // quick controls in their own window (Settings › Quick controls)
let settingsWin = null;
let positionWin = null;
let ha = null;
let haStatus = 'Not connected';
const registeredHotkeys = {}; // view -> accelerator
const updater = new Updater();
const timers = new TimerWatcher();
let timerWin = null;
let mediaWin = null;
let registeredMediaHotkey = null;
// Media player panel: cfg is the settings it shows with (a Settings preview uses unsaved ones).
const mw = { visible: false, cfg: null, wall: { file: '', data: '' }, art: new Map(), artBusy: new Set(), drag: null, lastSize: null, shownAt: 0 };
// What the timer window shows: real timers, or a preview from Settings (unsaved settings).
const tw = { visible: false, preview: null, alerting: new Set(), lastSize: null, drag: null };

// overlay state
const ov = {
  visible: false,
  mode: null,         // 'ring' | 'hotkey' | 'test'
  gen: 0,
  remaining: 0,
  hover: false,
  timer: null,
  showCamera: false,
  showControls: false,
  s: null,            // settings used for the current showing (preview uses unsaved ones)
  camIndex: 0,
  subId: null,
  sessionId: null,
  queued: [],
};

nativeTheme.themeSource = 'dark';

// ---------------------------------------------------------------------------- helpers

function displayFor(s) {
  const all = screen.getAllDisplays();
  return all.find((d) => d.id === s.placement.displayId) || screen.getPrimaryDisplay();
}

// ---- cameras
const camOf = (s, i) => (s.cameras && s.cameras[i]) || { camera: '', trigger: '', title: 'Camera', aspect: [3, 4] };
const aspectOf = (s, i) => camOf(s, i).aspect || [3, 4];
/** Indexes of cameras that have a camera entity set. */
const liveCams = (s) => (s.cameras || []).map((c, i) => (c.camera ? i : -1)).filter((i) => i >= 0);

const TABS_H = 36; // the page tabs above the tiles, when there's more than one page

/** The page a control is on (a name from controlPages; the first when it has none or an old one). */
function pageOf(s, c) {
  const pages = s.controlPages && s.controlPages.length ? s.controlPages : ['Home'];
  return pages.includes(c.page) ? c.page : pages[0];
}

/** Grid cells the tiles take: a thermostat is two wide (with 3+ columns) for its arrows. */
function cellsFor(s, list) {
  const cols = Math.max(1, Math.min(8, s.controlsColumns || 4));
  return list.reduce((n, c) => n + (cols >= 3 && String(c.entity_id).startsWith('climate.') ? 2 : 1), 0);
}

/** Cells on the fullest page – the window is sized for that, so switching pages doesn't jump. */
function tilesPerView(s) {
  const pages = s.controlPages || [];
  if (pages.length < 2) return cellsFor(s, s.controls);
  return Math.max(1, ...pages.map((p) => cellsFor(s, s.controls.filter((c) => pageOf(s, c) === p))));
}

function controlsHeight(s, n) {
  if (!n) return 0;
  const cols = Math.max(1, Math.min(8, s.controlsColumns || 4));
  const rows = Math.ceil(n / cols);
  const tabs = (s.controlPages || []).length > 1 ? TABS_H : 0;
  return tabs + rows * TILE_H + (rows - 1) * TILE_GAP + GRID_PAD * 2;
}

/** Card rectangle (without shadow padding) for the camera area and/or controls. */
function cardRect(s, showCamera, showControls, camIndex = 0) {
  const wa = displayFor(s).workArea;
  const p = s.placement;
  const edge = SHADOW + frameWidth(s);
  let w = Math.max(220, Math.min(p.width || 360, wa.width - 2 * edge));
  const asp = aspectOf(s, camIndex);
  let camH = s.lockAspect && asp[0] > 0
    ? Math.round((w * asp[1]) / asp[0])
    : Math.max(160, p.height || 480);
  const ctrlH = showControls ? controlsHeight(s, tilesPerView(s)) + (showCamera ? 0 : CTRL_HEAD) : 0;
  let h = (showCamera ? camH : 0) + ctrlH;
  const maxH = wa.height - 2 * edge;
  if (h > maxH && showCamera) {
    camH = Math.max(120, camH - (h - maxH));
    h = camH + ctrlH;
  }
  let x = p.x < 0 ? wa.x + wa.width - w - MARGIN : wa.x + p.x;
  let y = p.y < 0 ? wa.y + wa.height - h - MARGIN : wa.y + p.y;
  x = Math.max(wa.x + edge, Math.min(x, wa.x + wa.width - w - edge));
  y = Math.max(wa.y + edge, Math.min(y, wa.y + wa.height - h - edge));
  return { x, y, width: w, height: h, camH };
}

/** Window bounds: the card plus its frame plus room for the shadow. */
function windowBounds(r, s) {
  const e = SHADOW + frameWidth(s);
  return { x: r.x - e, y: r.y - e, width: r.width + 2 * e, height: r.height + 2 * e };
}

function cameraRect(s, camIndex = 0) {
  const r = cardRect(s, true, false, camIndex);
  return { x: r.x, y: r.y, width: r.width, height: r.height };
}

function token() {
  return store.getToken(settings);
}

function watchList() {
  return [
    ...settings.cameras.map((c) => c.trigger),
    ...settings.controls.map((c) => c.entity_id),
    ...timers.watched(),
    ...((settings.media && settings.media.players) || []),
    ...(settings.alerts || []).filter((a) => a.enabled).map((a) => a.entity_id),
    ...((settings.dnd && settings.dnd.follow) || []),
  ].filter(Boolean);
}

function send(win, channel, data) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, data);
}

// ---------------------------------------------------------------------------- Home Assistant

function startHa() {
  if (ha) ha.stop();
  ha = null;
  const t = token();
  if (!t) {
    setStatus('No access token – open Settings');
    return;
  }
  ha = new HaClient(settings.haUrl, t, settings.haUrlRemote);
  timers.setClient(ha);
  ha.on('status', setStatus);
  ha.on('connected', async () => {
    // Timer lists appear when a voice satellite is added, so look for them on every connect.
    await timers.onConnected();
    if (ha) await ha.setWatch(watchList());
    timers.refreshAll();
    // Messages that Home Assistant automations send to the desktop.
    if (ha) ha.subscribe({ type: 'subscribe_events', event_type: 'ha_overlay_notify' }, onHaMessage).catch(() => {});
    // Colours from a Home Assistant theme, kept up to date when themes are reloaded or changed.
    refreshTheme();
    if (ha) ha.subscribe({ type: 'subscribe_events', event_type: 'themes_updated' }, () => refreshTheme()).catch(() => {});
  });
  ha.on('state', (id, st, changed) => {
    timers.onState(id, st, changed);
    checkAlerts(id, st, changed);
    if (settings.dnd.follow.includes(id)) { lastQuiet = quiet(); buildTrayMenu(); send(settingsWin, 'settings:dndState', dndState()); }
    if (changed && !['unavailable', 'unknown', ''].includes(st.state)) {
      settings.cameras.forEach((c, i) => {
        if (c.trigger !== id || !c.camera) return;
        // Sensors pop up when they turn on; events (doorbell presses) on any new value.
        const d = id.split('.')[0];
        if (['binary_sensor', 'input_boolean', 'switch'].includes(d) && st.state !== 'on') return;
        ring(i);
      });
    }
    if (settings.controls.some((c) => c.entity_id === id)) pushControls();
    if (mw.visible && mediaCfg().players.includes(id)) pushMedia();
    if (settings.media.players.includes(id)) nowPlayingToast(id, st);
  });
  ha.start(watchList());
}

// Say so when the connection has been down a while (laptop lid shut, Home Assistant restarting),
// and when it's back – once each, not for every retry.
let downSince = 0;
let toldDown = false;
let downTimer = null;
function connectionNotice(s) {
  const up = /^Connected/.test(s);
  if (up) {
    clearTimeout(downTimer);
    downTimer = null;
    downSince = 0;
    if (toldDown && settings.connectionNotices && !quiet()) desktopToastPlain('Home Assistant', 'Connected again' + (/remote/.test(s) ? ' (using the remote address)' : ''), null, null);
    toldDown = false;
    return;
  }
  if (/token|No access/i.test(s) || downSince) return;
  downSince = Date.now();
  downTimer = setTimeout(() => {
    if (!downSince || !settings.connectionNotices) return;
    toldDown = true;
    if (!quiet()) desktopToastPlain('Lost connection to Home Assistant', 'Trying again in the background. Quick controls and the doorbell popup are paused until it’s back.', null, () => openSettings('connection'));
  }, 120000);
}

// ---------------------------------------------------------------------------- Home Assistant theme

const themeState = { vars: null, note: '', name: '' };

/** The accent the windows use: the Home Assistant theme's, when matching it, else the app's. */
function appAccent(s) {
  return (themeState.vars && themeState.vars['--accent']) || s.accent;
}

async function refreshTheme() {
  const t = settings.haTheme || {};
  let next = { vars: null, note: '', name: '' };
  if (t.match && ha && ha.connected) {
    try {
      const r = await ha.call({ type: 'frontend/get_themes' });
      const name = t.name || r.default_dark_theme || r.default_theme || 'default';
      if (name === 'default' || !r.themes || !r.themes[name]) {
        next = { vars: null, name, note: name === 'default' ? 'Home Assistant’s built-in theme – the app’s own colours already match it closely.' : 'That theme isn’t in Home Assistant any more.' };
      } else {
        const v = themes.varsFor(r.themes[name], t.keepAccent);
        next = { vars: v.vars, note: v.note, name };
      }
    } catch (e) {
      next = { vars: themeState.vars, note: 'Couldn’t read the theme: ' + ((e && e.message) || e), name: themeState.name };
    }
  } else if (t.match) {
    next = { ...themeState }; // keep the last one while disconnected
  }
  const changed = JSON.stringify(next.vars) !== JSON.stringify(themeState.vars);
  Object.assign(themeState, next);
  if (changed) {
    for (const w of BrowserWindow.getAllWindows()) send(w, 'theme:apply', themeState.vars);
    if (mw.visible) pushMedia();
    if (ov.visible && ov.s) send(overlayWin, 'overlay:accent', appAccent(ov.s));
    renderTimers();
  }
  send(settingsWin, 'settings:themeNote', { note: themeState.note, name: themeState.name });
}
ipcMain.handle('theme:get', () => themeState.vars);
ipcMain.handle('theme:list', async () => {
  if (!ha || !ha.connected) return { names: [], current: '' };
  const r = await ha.call({ type: 'frontend/get_themes' });
  return { names: Object.keys(r.themes || {}).sort((a, b) => a.localeCompare(b)), current: r.default_dark_theme || r.default_theme || 'default', note: themeState.note };
});

function setStatus(s) {
  connectionNotice(s);
  haStatus = s;
  if (mw.visible) pushMedia();
  if (tray) {
    tray.setToolTip('HA Overlay – ' + s);
    buildTrayMenu();
  }
  send(settingsWin, 'settings:status', s);
}

function describeControls(s) {
  return s.controls.map((c) => ({ ...controls.describe(c, ha && ha.states[c.entity_id]), page: pageOf(s, c) }));
}
// Countdowns and "5 min ago" on sensor tiles move on with the clock, not only when the state changes.
setInterval(() => { if ((ov.visible && ov.showControls) || cw.visible) pushControls(); }, 60000).unref?.();

function pushControls() {
  if (cw.visible) send(controlsWin, 'overlay:controls', describeControls(cw.s));
  if (!ov.visible || !ov.showControls) return;
  send(overlayWin, 'overlay:controls', describeControls(ov.s));
}

// ---------------------------------------------------------------------------- quick controls window

const CAMERA_TITLE = 'HA Overlay – Camera';
const CONTROLS_TITLE = 'HA Overlay – Quick controls';
const separateControls = (s) => s.controlsWindow === 'separate';
// The separate quick controls window: shown with a camera ring (closes with it) or on its own.
const cw = { visible: false, s: null, withCamera: false, drag: null };

function createControlsWin() {
  controlsWin = new BrowserWindow({
    title: CONTROLS_TITLE, // window rules (e.g. KDE's) can match this
    width: 400,
    height: 300,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    type: isMac ? 'panel' : undefined,
    webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  controlsWin.setAlwaysOnTop(true, 'screen-saver');
  if (isMac) controlsWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  controlsWin.on('page-title-updated', (e) => e.preventDefault());
  controlsWin.loadFile(path.join(RENDERER, 'overlay.html'));
  controlsWin.on('closed', () => { controlsWin = null; cw.visible = false; });
}

/** Where the separate controls card goes: where it was dragged, else beside the camera, else the camera's corner. */
function controlsCardRect(s, cameraCard) {
  const cam = cardRect(s, false, true); // width and height of a controls-only card at the camera's spot
  const w = cam.width, h = cam.height;
  const gap = 12;
  const p = s.controlsPlacement || {};
  let wa, x, y;
  if (p.x >= 0 && p.y >= 0) {
    const d = screen.getAllDisplays().find((dd) => dd.id === p.displayId) || displayFor(s);
    wa = d.workArea;
    x = wa.x + p.x;
    y = wa.y + p.y;
  } else if (cameraCard) {
    wa = displayFor(s).workArea;
    const edge = SHADOW + frameWidth(s);
    // To the left of the camera, lined up with its bottom; above it if there's no room.
    if (cameraCard.x - gap - w - edge >= wa.x) {
      x = cameraCard.x - gap - 2 * edge - w;
      y = cameraCard.y + cameraCard.height - h;
    } else {
      x = cameraCard.x;
      y = cameraCard.y - gap - 2 * edge - h;
    }
  } else {
    return cam;
  }
  const edge = SHADOW + frameWidth(s);
  x = Math.max(wa.x + edge, Math.min(x, wa.x + wa.width - w - edge));
  y = Math.max(wa.y + edge, Math.min(y, wa.y + wa.height - h - edge));
  return { x, y, width: w, height: h };
}

function showControlsWin(mode, s, cameraCard, hint = '') {
  if (!controlsWin) createControlsWin();
  const r = controlsCardRect(s, cameraCard);
  controlsWin.setBounds(windowBounds(r, s));
  Object.assign(cw, { visible: true, s, withCamera: !!cameraCard });
  const show = () => {
    send(controlsWin, 'overlay:show', {
      gen: -1, restartCamera: false, mode, showCamera: false, showControls: true, camH: 0,
      columns: Math.max(1, Math.min(8, s.controlsColumns || 4)),
    pages: (s.controlPages || []).length > 1 ? s.controlPages : [],
      controls: describeControls(s),
      seconds: 0, accent: appAccent(s), pad: SHADOW,
      frame: s.frameStyle || 'minimal', shadow: s.shadowStrength || 'strong',
      hotkeyHint: mode === 'hotkey' ? hint : '',
      platform: process.platform,
      draggable: true,
    });
    controlsWin.showInactive();
    controlsWin.setAlwaysOnTop(true, 'screen-saver');
    controlsWin.moveTop();
    if (!isLinux) controlsWin.setIgnoreMouseEvents(true, { forward: true });
  };
  if (controlsWin.webContents.isLoading()) controlsWin.webContents.once('did-finish-load', show);
  else show();
}

function hideControlsWin() {
  cw.visible = false;
  cw.withCamera = false;
  cw.drag = null;
  if (!controlsWin) return;
  send(controlsWin, 'overlay:hide');
  controlsWin.hide();
}

const fromControls = (e) => !!controlsWin && e.sender === controlsWin.webContents;

ipcMain.on('controls:dragStart', () => {
  if (!controlsWin) return;
  const b = controlsWin.getBounds();
  const c = screen.getCursorScreenPoint();
  cw.drag = { cx: c.x, cy: c.y, x: b.x, y: b.y };
});
ipcMain.on('controls:drag', () => {
  const d = cw.drag;
  if (!d || !controlsWin) return;
  const c = screen.getCursorScreenPoint();
  controlsWin.setPosition(Math.round(d.x + c.x - d.cx), Math.round(d.y + c.y - d.cy));
});
ipcMain.on('controls:dragEnd', (_e, info) => {
  if (!cw.drag) return;
  cw.drag = null;
  if (!controlsWin || !(info && info.moved)) return;
  const e = SHADOW + frameWidth(settings);
  const b = controlsWin.getBounds();
  const card = { x: b.x + e, y: b.y + e, width: Math.max(1, b.width - 2 * e), height: Math.max(1, b.height - 2 * e) };
  const d = screen.getDisplayMatching(card);
  settings.controlsPlacement = { displayId: d.id, x: Math.max(0, card.x - d.workArea.x), y: Math.max(0, card.y - d.workArea.y) };
  store.save(settings);
  if (settingsWin) send(settingsWin, 'settings:controlsPlacement', settings.controlsPlacement);
});

// ---------------------------------------------------------------------------- overlay window

function createOverlay() {
  overlayWin = new BrowserWindow({
    title: 'HA Overlay – Camera', // window rules (e.g. KDE's) can match this
    width: 400,
    height: 560,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    // Not focusable:false – on Windows that stops clicks reaching the buttons. It is
    // shown with showInactive(), so it still never takes focus when it pops up.
    hasShadow: false,
    alwaysOnTop: true,
    type: isMac ? 'panel' : undefined,
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  overlayWin.setAlwaysOnTop(true, 'screen-saver');
  if (isMac) overlayWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  overlayWin.on('page-title-updated', (e) => e.preventDefault()); // keep the title set here
  overlayWin.loadFile(path.join(RENDERER, 'overlay.html'));
  overlayWin.on('closed', () => { overlayWin = null; });
}

// Which view a shortcut opens, for the hint shown in the quick controls header.
const VIEWS = ['camera', 'both', 'controls'];
const HOTKEY_VIEWS = [...VIEWS, 'dashboard'];
function hintFor(s, showCamera, showControls) {
  const k = showCamera ? (showControls ? 'both' : 'camera') : 'controls';
  return prettyAccel((s.hotkeys || {})[k]);
}

function showOverlay(mode, s, { showCamera, showControls, camIndex = 0, _keepControls = false }) {
  if (!overlayWin) return;
  showControls = showControls && s.controls.length > 0;
  if (!showCamera && !showControls) showCamera = true;
  if (!camOf(s, camIndex).camera) camIndex = liveCams(s)[0] ?? 0;

  // Quick controls in their own window: the camera keeps this one.
  if (separateControls(s) && showControls) {
    if (!showCamera) {
      if (ov.visible) hideOverlay();
      showControlsWin(mode, s, null, hintFor(s, false, true));
      return;
    }
    const camCard = cardRect(s, true, false, camIndex);
    showOverlay(mode, s, { showCamera: true, showControls: false, camIndex, _keepControls: true });
    showControlsWin(mode, s, camCard, hintFor(s, true, true));
    return;
  }
  if (cw.visible && !_keepControls) hideControlsWin();
  // Window rules (KDE and others) can tell the two apart by title.
  const title = showCamera ? CAMERA_TITLE : CONTROLS_TITLE;
  if (overlayWin.getTitle() !== title) overlayWin.setTitle(title);

  const r = cardRect(s, showCamera, showControls, camIndex);
  overlayWin.setBounds(windowBounds(r, s));

  const restartCamera = !(ov.visible && ov.showCamera && showCamera && ov.camIndex === camIndex && ov.s === s);
  if (restartCamera) {
    ov.gen++;
    endSession();
  }
  Object.assign(ov, { visible: true, mode, s, showCamera, showControls, camIndex, hover: false });
  // The camera always closes itself (battery doorbells, and Nest streams end after ~5 min);
  // quick controls on their own stay until closed.
  ov.remaining = showCamera ? Math.max(5, s.showSeconds || 60) : 0;

  send(overlayWin, 'overlay:show', {
    gen: ov.gen,
    restartCamera,
    mode,
    showCamera,
    showControls,
    camH: r.camH,
    columns: Math.max(1, Math.min(8, s.controlsColumns || 4)),
    pages: (s.controlPages || []).length > 1 ? s.controlPages : [],
    controls: describeControls(s),
    title: camOf(s, camIndex).title || 'Camera',
    camIndex,
    camCount: liveCams(s).length,
    camPos: liveCams(s).indexOf(camIndex) + 1,
    audio: !!s.streamAudio,
    live: camOf(s, camIndex).live === 'pictures' ? 'pictures' : 'auto',
    notices: s.cameraNotices !== false,
    chime: mode === 'ring' ? sounds.forCamera(s, camOf(s, camIndex)) : null,
    chimeVolume: Math.max(0, Math.min(100, s.chimeVolume ?? 80)) / 100,
    seconds: ov.remaining,
    accent: appAccent(s),
    pad: SHADOW,
    frame: s.frameStyle || 'minimal',
    shadow: s.shadowStrength || 'strong',
    hotkeyHint: mode === 'hotkey' ? hintFor(s, showCamera, showControls) : '',
    platform: process.platform,
  });

  overlayWin.showInactive();
  overlayWin.setAlwaysOnTop(true, 'screen-saver');
  overlayWin.moveTop();
  setClickThrough(true);

  clearInterval(ov.timer);
  ov.timer = null;
  if (ov.remaining > 0) ov.timer = setInterval(tick, 1000);
}

// The see-through margin (room for the shadow) lets clicks pass to the windows behind;
// the card itself takes them. Linux can't forward mouse moves, so it stays clickable there.
function setClickThrough(on) {
  if (!overlayWin || isLinux) return;
  overlayWin.setIgnoreMouseEvents(on, { forward: true });
}
ipcMain.on('overlay:interactive', (e, v) => {
  if (fromControls(e)) { if (!isLinux) controlsWin.setIgnoreMouseEvents(!v, { forward: true }); return; }
  setClickThrough(!v);
});

function tick() {
  if (!ov.hover) ov.remaining--;
  send(overlayWin, 'overlay:countdown', { remaining: ov.remaining, paused: ov.hover });
  if (ov.remaining <= 0) hideOverlay();
}

function hideOverlay() {
  clearInterval(ov.timer);
  ov.timer = null;
  ov.gen++;
  ov.visible = false;
  ov.mode = null;
  endSession();
  send(overlayWin, 'overlay:hide');
  if (overlayWin) overlayWin.hide();
  if (cw.visible && cw.withCamera) hideControlsWin(); // they came with the camera, so they go with it
}

function ring(i = 0) {
  const s = settings;
  const cam = camOf(s, i);
  if (!cam.camera) return;
  const held = quiet() && s.dnd.holdRings;
  if (!held) showOverlay('ring', s, { showCamera: true, showControls: !!s.showControlsOnRing, camIndex: i });
  // Into History, with a picture: the camera's "picture for history" if set (a still that works
  // for battery cameras), else the camera itself.
  if (s.historyKeep) {
    const e = history.add({ kind: 'ring', title: cam.title || 'Doorbell', message: held ? 'Rang during Do not disturb' : '', missed: held, source: cam.camera });
    const pic = cam.still || cam.camera;
    if (ha) setTimeout(() => ha && ha.snapshot(pic).then((d) => history.setImage(e.id, d)).catch(() => {}), held ? 0 : 1500);
  }
  if (held) buildTrayMenu();
}

// ---------------------------------------------------------------------------- alerts, messages, Do not disturb

const quiet = () => alerts.isQuiet(settings.dnd, new Date(), ha && ha.states);
const alertPrev = new Map(); // entity -> last state seen, to know what it changed from

function checkAlerts(id, st, changed) {
  const rules = (settings.alerts || []).filter((r) => r.enabled && r.entity_id === id);
  if (!rules.length) return;
  const old = alertPrev.get(id);
  alertPrev.set(id, st.state);
  // The first state after (re)connecting only sets the starting point.
  if (!changed || old === undefined) return;
  for (const r of rules) {
    if (alerts.matches(r, old, st.state)) fireAlert(r, st, old);
  }
}

function fireAlert(rule, st, old, { test = false } = {}) {
  const name = (st && st.attributes && st.attributes.friendly_name) || rule.name || rule.entity_id;
  const w = alerts.words(rule, name, st, old);
  const held = !test && quiet();
  if (settings.historyKeep && !test) history.add({ kind: 'alert', title: w.title, message: w.message, source: rule.entity_id, missed: held && settings.dnd.holdAlerts });
  if (!(held && settings.dnd.holdAlerts)) desktopToast(w.title, w.message, null);
  // Phones: sent from here unless Home Assistant's own automation does it (works when the PC is off).
  if (rule.phone.length && (test || !rule.always) && !(held && settings.dnd.holdPhone) && ha) {
    for (const svc of rule.phone) {
      ha.call({ type: 'call_service', domain: 'notify', service: svc, service_data: { title: w.title, message: w.message } }).catch(() => {});
    }
  }
  return w;
}

/**
 * A message from a Home Assistant automation: event ha_overlay_notify with
 * title, message, optional image (a camera.* or image.* entity), computer (only this PC, by name)
 * and important (shown even during Do not disturb).
 */
function onHaMessage(ev) {
  if (!settings.haMessages) return;
  const d = (ev && ev.data) || {};
  if (d.computer && String(d.computer).toLowerCase() !== os.hostname().toLowerCase()) return;
  const title = String(d.title || 'Home Assistant').slice(0, 120);
  const message = String(d.message || '').slice(0, 500);
  const held = quiet() && settings.dnd.holdAlerts && !d.important;
  const e = settings.historyKeep ? history.add({ kind: 'message', title, message, missed: held, source: 'automation' }) : null;
  const pic = typeof d.image === 'string' && /^(camera|image)\.[a-z0-9_]+$/.test(d.image) ? d.image : '';
  const show = (img) => { if (!held) desktopToast(title, message, img); };
  if (pic && ha) {
    ha.snapshot(pic).then((img) => { if (e) history.setImage(e.id, img); show(img); }).catch(() => show(null));
  } else {
    show(null);
  }
}

/** A desktop notification; clicking it opens History. */
function desktopToast(title, body, image) {
  if (!Notification.isSupported()) return;
  let icon;
  try { if (image) icon = nativeImage.createFromDataURL(image).resize({ width: 256 }); } catch {}
  const n = new Notification({ title, body, icon: icon || path.join(ASSETS, 'icon.png') });
  n.on('click', () => openSettings('history'));
  n.show();
}

// Keep the phone automations ("even when this PC is off") in step with the alerts.
async function syncAlertAutomations(before, after) {
  if (!ha) return [];
  const problems = [];
  const want = new Map(after.filter((r) => r.enabled && r.always && r.phone.length).map((r) => [r.id, r]));
  for (const r of before) {
    if ((r.always && r.phone.length) && !want.has(r.id)) {
      try { await ha.rest('DELETE', `/api/config/automation/config/${alerts.automationId(r)}`); } catch {}
    }
  }
  for (const r of want.values()) {
    const st = ha.states[r.entity_id];
    const name = (st && st.attributes && st.attributes.friendly_name) || r.name || r.entity_id;
    try {
      await ha.rest('POST', `/api/config/automation/config/${alerts.automationId(r)}`, alerts.automationFor(r, name));
    } catch (e) {
      problems.push(`${r.name || r.entity_id}: ${(e && e.message) || e}`);
    }
  }
  return problems;
}

ipcMain.handle('alerts:test', (_e, rule) => {
  const [r] = cleanAlerts([rule]);
  if (!r) return { ok: false };
  const st = (ha && ha.states[r.entity_id]) || { state: r.to || 'on', attributes: {} };
  const shown = r.when === 'to' ? { ...st, state: r.to } : st;
  fireAlert(r, shown, st.state, { test: true });
  return { ok: true };
});
ipcMain.handle('alerts:phones', async () => {
  if (!ha || !ha.connected) return [];
  const all = await ha.call({ type: 'get_services' });
  return Object.keys((all && all.notify) || {}).filter((s) => s.startsWith('mobile_app_')).sort();
});
ipcMain.handle('alerts:computerName', () => os.hostname());
ipcMain.handle('history:list', () => history.list());
ipcMain.handle('history:image', (_e, id) => history.image(id));
ipcMain.handle('history:remove', (_e, id) => { history.remove(String(id)); buildTrayMenu(); return true; });
ipcMain.handle('history:clear', async () => {
  const r = await dialog.showMessageBox(settingsWin, {
    type: 'question', buttons: ['Clear history', 'Cancel'], defaultId: 1, cancelId: 1,
    title: 'Clear history', message: 'Clear the whole history?', detail: 'Every ring, alert and message and their pictures are deleted. This can’t be undone.',
  });
  if (r.response !== 0) return false;
  history.clear();
  buildTrayMenu();
  return true;
});
ipcMain.on('history:seen', () => { history.markSeen(); buildTrayMenu(); });
history.onChange(() => send(settingsWin, 'history:changed'));

/** What's making it quiet right now, in words (tray menu and Settings). */
function dndState() {
  const d = settings.dnd;
  const t = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (d.until > Date.now()) return { quiet: true, text: `Paused until ${t(d.until)}` };
  const on = alerts.followedOn(d, ha && ha.states);
  if (on.length) {
    const st = ha.states[on[0]];
    const name = (st.attributes && st.attributes.friendly_name) || on[0];
    return { quiet: true, text: `${name.replace(/\s*Do Not Disturb( sensor)?$/i, '')}'s Do not disturb is on` };
  }
  if (quiet()) return { quiet: true, text: 'Quiet hours now' };
  return { quiet: false, text: 'Off right now' };
}
ipcMain.handle('settings:dndState', () => dndState());

function pauseDnd(ms) {
  settings.dnd.until = ms ? Date.now() + ms : 0;
  store.save(settings);
  buildTrayMenu();
  send(settingsWin, 'settings:dnd', settings.dnd);
}
// The tray shows whether it's quiet; check once a minute so it follows the schedule.
let lastQuiet = null;
setInterval(() => {
  const q = quiet();
  if (q !== lastQuiet) { lastQuiet = q; buildTrayMenu(); }
}, 60000).unref?.();

ipcMain.on('overlay:switchCamera', (_e, delta) => {
  if (!ov.visible || !ov.showCamera) return;
  const list = liveCams(ov.s);
  if (list.length < 2) return;
  const pos = list.indexOf(ov.camIndex);
  const next = list[(pos + (delta < 0 ? -1 : 1) + list.length) % list.length];
  showOverlay(ov.mode, ov.s, { showCamera: true, showControls: ov.showControls, camIndex: next });
});

/** A view's shortcut: opens it, or closes the camera/quick controls if they're already open. */
function toggleView(view) {
  if (ov.visible || cw.visible) {
    hideOverlay();
    hideControlsWin();
    return;
  }
  openView(view);
}

/** Open 'camera' (alone), 'both' (camera with quick controls) or 'controls' (alone). */
function openView(view) {
  const hasCam = liveCams(settings).length > 0;
  if (view === 'controls' || !hasCam) {
    if (!settings.controls.length) { openSettings(hasCam ? 'controls' : 'doorbell'); return; }
    showOverlay('hotkey', settings, { showCamera: false, showControls: true });
    return;
  }
  showOverlay('hotkey', settings, { showCamera: true, showControls: view === 'both' });
}

// ---------------------------------------------------------------------------- WebRTC signalling

function currentCamera() {
  return camOf(ov.s || settings, ov.camIndex).camera;
}

async function endSession() {
  const id = ov.subId;
  ov.subId = null;
  ov.sessionId = null;
  ov.queued = [];
  if (id != null && ha) await ha.unsubscribe(id);
}

function sendCandidate(camera, sessionId, candidate) {
  if (!ha) return;
  ha.call({ type: 'camera/webrtc/candidate', entity_id: camera, session_id: sessionId, candidate })
    .catch(() => {});
}

// Returns { config } or { error }: a camera without live view is expected, not worth Electron
// logging a stack trace for every time it pops up.
ipcMain.handle('webrtc:getConfig', async (_e, { gen }) => {
  if (!ha || !ha.connected) return { error: 'not connected to Home Assistant' };
  if (gen !== ov.gen) return { error: 'stale' };
  try {
    return { config: await ha.call({ type: 'camera/webrtc/get_client_config', entity_id: currentCamera() }) };
  } catch (e) {
    return { error: (e && e.message) || String(e) };
  }
});

ipcMain.on('webrtc:offer', async (_e, { gen, sdp }) => {
  if (gen !== ov.gen || !ha) return;
  await endSession();
  const camera = currentCamera();
  try {
    ov.subId = await ha.subscribe(
      { type: 'camera/webrtc/offer', entity_id: camera, offer: sdp },
      (ev) => {
        if (gen !== ov.gen) return;
        if (ev && ev.type === 'session') {
          ov.sessionId = ev.session_id;
          ov.queued.forEach((c) => sendCandidate(camera, ov.sessionId, c));
          ov.queued = [];
          return;
        }
        send(overlayWin, 'webrtc:event', { gen, event: ev });
      }
    );
  } catch (e) {
    send(overlayWin, 'webrtc:event', { gen, event: { type: 'error', message: e.message } });
  }
});

ipcMain.on('webrtc:candidate', (_e, { gen, candidate }) => {
  if (gen !== ov.gen) return;
  if (ov.sessionId) sendCandidate(currentCamera(), ov.sessionId, candidate);
  else ov.queued.push(candidate);
});

ipcMain.handle('camera:snapshot', async () => {
  if (!ha) throw new Error('not connected to Home Assistant');
  return ha.snapshot(currentCamera());
});

// Dragging the camera by its title bar: moves the window and keeps the spot (as Set position does).
let ovDrag = null;
ipcMain.on('overlay:dragStart', (e) => {
  if (fromControls(e) || !overlayWin || !ov.visible || !ov.showCamera) return;
  const b = overlayWin.getBounds();
  const c = screen.getCursorScreenPoint();
  ovDrag = { cx: c.x, cy: c.y, x: b.x, y: b.y };
});
ipcMain.on('overlay:drag', () => {
  if (!ovDrag || !overlayWin) return;
  const c = screen.getCursorScreenPoint();
  overlayWin.setPosition(Math.round(ovDrag.x + c.x - ovDrag.cx), Math.round(ovDrag.y + c.y - ovDrag.cy));
});
ipcMain.on('overlay:dragEnd', (_e, info) => {
  if (!ovDrag) return;
  ovDrag = null;
  if (!overlayWin || !(info && info.moved)) return;
  const e = SHADOW + frameWidth(settings);
  const b = overlayWin.getBounds();
  const card = { x: b.x + e, y: b.y + e, width: Math.max(1, b.width - 2 * e), height: Math.max(1, b.height - 2 * e) };
  const d = screen.getDisplayMatching(card);
  settings.placement = { ...settings.placement, displayId: d.id, x: Math.max(0, card.x - d.workArea.x), y: Math.max(0, card.y - d.workArea.y) };
  store.save(settings);
  if (ov.s && ov.s !== settings) ov.s.placement = { ...ov.s.placement, ...settings.placement };
  if (settingsWin) send(settingsWin, 'settings:placementMoved', settings.placement);
  // The quick controls window, if it came with the camera, follows.
  if (cw.visible && cw.withCamera && cw.s && (cw.s.controlsPlacement || {}).x < 0) {
    showControlsWin('ring', cw.s, cardRect(settings, true, false, ov.camIndex));
  }
});

ipcMain.on('overlay:close', (e) => {
  if (fromControls(e)) hideControlsWin();
  else hideOverlay();
});
ipcMain.on('overlay:hover', (e, v) => {
  if (fromControls(e)) return;
  ov.hover = !!v;
  if (ov.timer) send(overlayWin, 'overlay:countdown', { remaining: ov.remaining, paused: ov.hover });
});

ipcMain.on('overlay:videoSize', (_e, { w, h }) => {
  if (!(w >= 160 && h >= 160)) return;
  const g = gcd(w, h);
  const aw = w / g, ah = h / g;
  if (ov.s !== settings) return; // previews use unsaved settings
  const cam = camOf(settings, ov.camIndex);
  if (aw === cam.aspect[0] && ah === cam.aspect[1]) return;
  cam.aspect = [aw, ah];
  store.save(settings);
  if (ov.visible && ov.s === settings && settings.lockAspect) {
    const r = cardRect(settings, ov.showCamera, ov.showControls, ov.camIndex);
    overlayWin.setBounds(windowBounds(r, settings));
    send(overlayWin, 'overlay:camH', r.camH);
  }
});

ipcMain.handle('control:action', async (_e, { entity_id, op, value }) => {
  if (!ha || !ha.connected) throw new Error('Not connected to Home Assistant');
  const allowed = [ov.s, cw.s, settings].some((s) => s && s.controls.some((c) => c.entity_id === entity_id));
  if (!allowed) throw new Error('Not one of your controls');
  const a = controls.actionFor(entity_id, ha.states[entity_id], op, value);
  if (!a) return false;
  await ha.callService(a[0], a[1], entity_id, a[2]);
  return true;
});

function gcd(a, b) {
  while (b) [a, b] = [b, a % b];
  return Math.max(1, a);
}

// ---------------------------------------------------------------------------- timers

const TIMER_PAD = 44; // see-through room around the timers for shadows and finish animations

function createTimerWin() {
  timerWin = new BrowserWindow({
    title: 'HA Overlay – Timers', // window rules (e.g. KDE's "Keep above") can match this
    width: 340,
    height: 200,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    type: isMac ? 'panel' : undefined,
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  timerWin.setAlwaysOnTop(true, 'screen-saver');
  if (isMac) timerWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  timerWin.loadFile(path.join(RENDERER, 'timer.html'));
  timerWin.webContents.on('did-finish-load', () => renderTimers());
  timerWin.on('closed', () => { timerWin = null; });
}

function timerSettings() {
  return (tw.preview && tw.preview.s) || settings.timers;
}

/** Whether a finished timer gets its attention animation with these settings. */
function timerAnimates(t) {
  if (!t.animation || t.animation === 'none') return false;
  if (t.animateWhen !== 'muted') return true;
  return !t.sound || t.sound === 'none' || !(t.volume > 0);
}

function renderTimers() {
  if (!timerWin) return;
  const t = timerSettings();
  const s = tw.preview ? tw.preview.full : settings;
  let items = tw.preview ? tw.preview.items : timers.list();
  if (!tw.preview && t.show === 'finished') items = items.filter((x) => x.status === 'finished');
  if (!tw.preview && !t.enabled) items = [];

  send(timerWin, 'timer:render', {
    items,
    theme: t.theme,
    size: t.size,
    digitColor: t.digitColor || '',
    accent: appAccent(s),
    animation: timerAnimates(t) ? t.animation : 'none',
    pad: TIMER_PAD,
    preview: !!tw.preview,
  });

  // Stop the alert sound once nothing finished is left on screen.
  const finished = new Set(items.filter((x) => x.status === 'finished').map((x) => x.key));
  if (tw.alerting.size && ![...tw.alerting].some((k) => finished.has(k))) {
    tw.alerting.clear();
    send(timerWin, 'timer:stopAlert');
  }

  if (items.length && !tw.visible) {
    tw.visible = true;
    if (tw.lastSize) placeTimerWin(tw.lastSize);
    timerWin.showInactive();
    timerWin.setAlwaysOnTop(true, 'screen-saver');
    timerWin.moveTop();
    setTimerClickThrough(true);
  } else if (!items.length && tw.visible) {
    tw.visible = false;
    timerWin.hide();
  }
}

const TIMER_SCALE = { small: 0.8, medium: 1, large: 1.3 }; // matches timer.js

/** Where the top-left of the timer cards goes: { x, y, display } for a card of width w. */
function timerCardSpot(t, w) {
  const p = t.placement || {};
  const d = screen.getAllDisplays().find((x) => x.id === p.displayId) || screen.getPrimaryDisplay();
  const wa = d.workArea;
  // Default spot: top-right corner. Otherwise the top-left of the cards; settings from before
  // 2.5.5 (no "card" flag) kept the top-left of the window, which has see-through room around it.
  const off = p.card ? 0 : TIMER_PAD;
  const x = p.x < 0 ? wa.x + wa.width - w - MARGIN : wa.x + p.x + off;
  const y = p.y < 0 ? wa.y + MARGIN : wa.y + p.y + off;
  return { x, y, wa, display: d };
}

function placeTimerWin(size) {
  if (!timerWin || tw.drag) return;
  const wa0 = timerCardSpot(settings.timers, 0).wa;
  const w = Math.max(120, Math.min(Math.round(size.w), wa0.width));
  const h = Math.max(80, Math.min(Math.round(size.h), wa0.height));
  const spot = timerCardSpot(settings.timers, w - 2 * TIMER_PAD);
  const wa = spot.wa;
  let x = spot.x - TIMER_PAD;
  let y = spot.y - TIMER_PAD;
  x = Math.max(wa.x - TIMER_PAD, Math.min(x, wa.x + wa.width - w + TIMER_PAD));
  y = Math.max(wa.y - TIMER_PAD, Math.min(y, wa.y + wa.height - h + TIMER_PAD));
  timerWin.setBounds({ x, y, width: w, height: h });
}

function setTimerClickThrough(on) {
  if (!timerWin || isLinux) return;
  timerWin.setIgnoreMouseEvents(on, { forward: true });
}

// Timer entities appeared or went (Home Assistant finished starting, a voice satellite added).
timers.on('sources', () => { if (ha) ha.setWatch(watchList()).then(() => timers.refreshAll()).catch(() => {}); });
timers.on('update', () => { if (!tw.preview) renderTimers(); });
timers.on('finished', (item) => {
  if (tw.preview) return;
  alertTimer(item.key, settings.timers, settings);
  if (settings.timers.notify) notifyTimer(item);
});

/** A desktop notification for a finished timer; clicking it brings the timers to the front. */
function notifyTimer(item) {
  if (!Notification.isSupported()) return;
  const name = item.name ? String(item.name) : '';
  const n = new Notification({
    title: name ? `${name} – timer finished` : 'Timer finished',
    body: item.device ? `On ${item.device}` : 'Click to show it',
    silent: true, // the timer window plays its own sound
  });
  n.on('click', () => {
    if (!timerWin) return;
    timerWin.showInactive();
    timerWin.setAlwaysOnTop(true, 'screen-saver');
    timerWin.moveTop();
  });
  n.show();
}

function alertTimer(key, t, s) {
  tw.alerting.add(key);
  const id = sounds.forTimer({ ...s, timers: t });
  if (!id) return;
  send(timerWin, 'timer:alert', {
    id,
    volume: Math.max(0, Math.min(100, t.volume ?? 80)) / 100,
    repeat: t.repeat !== false,
  });
}

ipcMain.on('timer:size', (_e, size) => {
  if (!size || !(size.w > 0) || !(size.h > 0)) return;
  tw.lastSize = size;
  if (tw.visible) placeTimerWin(size);
});
ipcMain.on('timer:interactive', (_e, v) => setTimerClickThrough(!v));

// Dragging a timer card moves the window with the pointer, then remembers the spot.
// (Done here rather than with a CSS drag region, which doesn't mix well with click-through.)
ipcMain.on('timer:dragStart', () => {
  if (!timerWin) return;
  const b = timerWin.getBounds();
  const c = screen.getCursorScreenPoint();
  tw.drag = { cx: c.x, cy: c.y, x: b.x, y: b.y };
});
ipcMain.on('timer:drag', () => {
  const d = tw.drag;
  if (!d || !timerWin) return;
  const c = screen.getCursorScreenPoint();
  timerWin.setPosition(Math.round(d.x + c.x - d.cx), Math.round(d.y + c.y - d.cy));
});
ipcMain.on('timer:dragEnd', (_e, info) => {
  if (!tw.drag) return;
  tw.drag = null;
  if (!timerWin || !(info && info.moved)) return; // just a click
  const b = timerWin.getBounds();
  const card = { x: b.x + TIMER_PAD, y: b.y + TIMER_PAD, width: Math.max(1, b.width - 2 * TIMER_PAD), height: Math.max(1, b.height - 2 * TIMER_PAD) };
  saveTimerPlacement(timerPlacementFrom(card));
  if (tw.lastSize) placeTimerWin(tw.lastSize); // keeps it on screen
});

/** A timer placement from the cards' rectangle on screen. */
function timerPlacementFrom(card) {
  const d = screen.getDisplayMatching(card);
  const wa = d.workArea;
  const atRight = Math.abs(wa.x + wa.width - (card.x + card.width) - MARGIN) <= 2;
  const atTop = Math.abs(card.y - wa.y - MARGIN) <= 2;
  if (atRight && atTop) return { displayId: d.id, x: -1, y: -1 };
  return { displayId: d.id, x: Math.max(0, Math.round(card.x - wa.x)), y: Math.max(0, Math.round(card.y - wa.y)), card: true };
}

/** Save a dragged position straight away, and keep an open Settings window in step. */
function saveTimerPlacement(p) {
  settings.timers.placement = p;
  store.save(settings);
  send(settingsWin, 'settings:timerPlacement', p);
}
ipcMain.on('timer:action', async (_e, { key, op }) => {
  if (tw.preview) {
    // Preview: buttons only affect the pretend timer.
    const it = tw.preview.items.find((x) => x.key === key);
    if (op === 'dismiss' || op === 'cancel' || !it) endTimerPreview();
    else if (op === 'pause' && it.status === 'active') Object.assign(it, { status: 'paused', remaining: (it.endsAt - Date.now()) / 1000, endsAt: null });
    else if (op === 'resume' && it.status === 'paused') Object.assign(it, { status: 'active', endsAt: Date.now() + it.remaining * 1000 });
    else if (op === 'add' && it.status === 'active') { it.endsAt += 60000; it.total += 60; }
    renderTimers();
    return;
  }
  try { await timers.action(key, op); } catch { /* the next update shows the real state */ }
});

// Settings › Timers › Preview: a short pretend timer that counts down, then finishes.
ipcMain.on('timers:preview', (_e, incoming) => {
  const full = cleanSettings(incoming);
  endTimerPreview();
  const now = Date.now();
  tw.preview = {
    s: full.timers,
    full,
    items: [{ key: 'preview', name: 'Pasta', device: 'Preview', status: 'active', endsAt: now + 8000, remaining: 8, total: 8 }],
  };
  tw.preview.tick = setInterval(() => {
    const it = tw.preview && tw.preview.items[0];
    if (it && it.status === 'active' && it.endsAt <= Date.now()) {
      Object.assign(it, { status: 'finished', endsAt: null, remaining: 0, finishedAt: Date.now() });
      renderTimers();
      alertTimer('preview', full.timers, full);
    }
  }, 250);
  tw.preview.end = setTimeout(endTimerPreview, 45000);
  renderTimers();
});

function endTimerPreview() {
  if (!tw.preview) return;
  clearInterval(tw.preview.tick);
  clearTimeout(tw.preview.end);
  tw.preview = null;
  tw.alerting.clear();
  send(timerWin, 'timer:stopAlert');
  renderTimers();
}

ipcMain.handle('timers:sources', async () => {
  if (!ha || !ha.connected) return { connected: false, list: timers.available };
  return { connected: true, list: await timers.discover() };
});

// ---------------------------------------------------------------------------- media player panel

const MEDIA_PAD = 18; // see-through room around the card for its shadow

function mediaCfg() {
  return mw.cfg || settings.media;
}

function createMediaWin() {
  mediaWin = new BrowserWindow({
    title: 'HA Overlay – Media player', // window rules (e.g. KDE's "Keep above") can match this
    width: 380 + 2 * MEDIA_PAD,
    height: 300,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    type: isMac ? 'panel' : undefined,
    webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  mediaWin.setAlwaysOnTop(true, 'floating');
  if (isMac) mediaWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  mediaWin.loadFile(path.join(RENDERER, 'media.html'));
  mediaWin.webContents.on('did-finish-load', () => pushMedia());
  // Clicking somewhere else puts it away, unless it has only just opened (the tray menu
  // closing can take the focus for a moment).
  mediaWin.on('blur', () => {
    if (mw.visible && mediaCfg().closeOnBlur && !mw.drag && Date.now() - mw.shownAt > 400) hideMedia();
  });
  mediaWin.on('closed', () => { mediaWin = null; mw.visible = false; });
}

/** The player to show: the one picked last time, else one that's playing, else the first. */
function mediaSelected(cfg) {
  const list = cfg.players;
  if (list.includes(settings.media.last)) return settings.media.last;
  const playing = list.find((id) => ha && ha.states[id] && ha.states[id].state === 'playing');
  return playing || list[0] || '';
}

function pushMedia() {
  if (!mw.visible || !mediaWin) return;
  const cfg = mediaCfg();
  const players = cfg.players.map((id) => withCover(cfg, media.describe(id, ha && ha.states[id])));
  send(mediaWin, 'media:render', {
    players,
    selected: mediaSelected(cfg),
    accent: cfg.accent || appAccent(settings),
    connected: !!(ha && ha.connected),
    wallpaper: wallpaperFor(cfg),
  });
  for (const p of players) loadArt(p.picture);
}

/** The background to draw. 'art' uses the cover the panel already has; a picture is read from disk once. */
function wallpaperFor(cfg) {
  const w = cfg.wallpaper || {};
  if (w.source === 'art') return { source: 'art', zoom: w.zoom, opacity: w.opacity };
  if (w.source !== 'picture' || !w.file) return null;
  if (mw.wall.file !== w.file) mw.wall = { file: w.file, data: wallpapers.dataUrl(w.file) };
  return mw.wall.data ? { source: 'picture', data: mw.wall.data, zoom: w.zoom, opacity: w.opacity } : null;
}

/**
 * Use a cover found online when the player sends none (or always, if chosen). The lookup runs
 * once per track; the panel is redrawn when it finishes.
 */
function withCover(cfg, p) {
  const mode = cfg.coverLookup || 'missing';
  if (mode === 'off' || !p.title || (mode === 'missing' && p.picture)) return p;
  const found = media.cachedCover(p);
  if (found === undefined) {
    media.lookupCover(p).then((url) => { if (url && mw.visible) pushMedia(); });
    return p;
  }
  if (found) p.picture = found;
  return p;
}

/** Album art is fetched here, with the token, and handed over as a data URL. */
function loadArt(url) {
  if (!url || !ha || mw.art.has(url) || mw.artBusy.has(url)) {
    if (url && mw.art.has(url)) send(mediaWin, 'media:art', { url, data: mw.art.get(url) });
    return;
  }
  mw.artBusy.add(url);
  ha.image(url).then((data) => {
    mw.art.set(url, data);
    while (mw.art.size > 24) mw.art.delete(mw.art.keys().next().value);
    send(mediaWin, 'media:art', { url, data });
  }).catch(() => send(mediaWin, 'media:art', { url, data: '' }))
    .finally(() => mw.artBusy.delete(url));
}

function placeMediaWin(size) {
  if (!mediaWin || mw.drag) return;
  const p = settings.media.placement || {};
  const d = screen.getAllDisplays().find((x) => x.id === p.displayId) || screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const wa = d.workArea;
  const w = Math.min(Math.round(size.w), wa.width);
  const h = Math.min(Math.round(size.h), wa.height);
  // Default: bottom-right, above the clock. Otherwise the card's top-left where it was dragged to.
  let x = p.x < 0 ? wa.x + wa.width - w - MARGIN + MEDIA_PAD : wa.x + p.x - MEDIA_PAD;
  let y = p.y < 0 ? wa.y + wa.height - h - MARGIN + MEDIA_PAD : wa.y + p.y - MEDIA_PAD;
  x = Math.max(wa.x - MEDIA_PAD, Math.min(x, wa.x + wa.width - w + MEDIA_PAD));
  y = Math.max(wa.y - MEDIA_PAD, Math.min(y, wa.y + wa.height - h + MEDIA_PAD));
  mediaWin.setBounds({ x: Math.round(x), y: Math.round(y), width: w, height: h });
}

function showMedia(cfg) {
  mw.cfg = cfg || null;
  if (!mediaCfg().players.length) { openSettings('media'); return; }
  if (!mediaWin) createMediaWin();
  mw.visible = true;
  mw.shownAt = Date.now();
  if (ha && cfg) ha.setWatch([...new Set([...watchList(), ...cfg.players])]);
  if (mw.lastSize) placeMediaWin(mw.lastSize);
  pushMedia();
  mediaWin.showInactive();
  mediaWin.focus();
}

function hideMedia() {
  mw.visible = false;
  if (mw.cfg && ha) ha.setWatch(watchList());
  mw.cfg = null;
  if (mediaWin) mediaWin.hide();
}

function toggleMedia() {
  if (mw.visible) hideMedia();
  else showMedia();
}

ipcMain.on('media:size', (_e, size) => {
  if (!size || !(size.w > 0) || !(size.h > 0)) return;
  mw.lastSize = { w: size.w + 2 * MEDIA_PAD, h: size.h + 2 * MEDIA_PAD };
  placeMediaWin(mw.lastSize);
});
ipcMain.on('media:close', () => hideMedia());
// "Now playing" notification when a chosen player starts a new track (optional).
const lastTrack = new Map();
function nowPlayingToast(id, st) {
  const a = (st && st.attributes) || {};
  const key = st && st.state === 'playing' && a.media_title ? `${a.media_title}|${a.media_artist || ''}` : '';
  const before = lastTrack.get(id);
  lastTrack.set(id, key || before || '');
  if (!settings.media.toast || !key || before === undefined || key === before) return;
  if (mw.visible || quiet()) return; // the player's open, or it's quiet time
  const p = media.describe(id, st);
  const title = p.title;
  const body = [p.artist, p.name].filter(Boolean).join(' · ');
  const show = (img) => desktopToastPlain(title, body, img, () => showMedia());
  if (p.picture && ha) ha.image(p.picture).then(show).catch(() => show(null));
  else show(null);
}

function desktopToastPlain(title, body, image, onClick) {
  if (!Notification.isSupported()) return;
  let icon;
  try { if (image) icon = nativeImage.createFromDataURL(image).resize({ width: 256 }); } catch {}
  const n = new Notification({ title, body, silent: true, icon: icon || path.join(ASSETS, 'icon.png') });
  if (onClick) n.on('click', onClick);
  n.show();
}

// ---------------------------------------------------------------------------- dashboard popup
//
// One view of a Home Assistant dashboard in a small window: our own header (view picker, refresh,
// keep on top, open in browser, close) above Home Assistant's own page in a WebContentsView.
// The page signs in with the app's token, kept in an in-memory session that's never written to disk.

const DASH_HEAD = 44;
let dashWin = null;
let dashView = null;
let dashSaveTimer = null;
const dashVisible = () => !!(dashWin && !dashWin.isDestroyed() && dashWin.isVisible());

function dashBase() {
  return (ha && ha.connected && ha.base) || settings.haUrl;
}

/** The page to show: /<dashboard>/<view> (Home Assistant's default dashboard is /lovelace). */
function dashUrl(d = settings.dashboard) {
  const p = d.url_path || 'lovelace';
  return `${dashBase()}/${p}${d.view ? '/' + d.view : ''}`;
}

function dashBounds() {
  const b = settings.dashboard.bounds;
  const d = (b && screen.getAllDisplays().find((x) => x.id === b.displayId)) || screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const wa = d.workArea;
  const w = Math.min(Math.max((b && b.width) || 760, 360), wa.width);
  const h = Math.min(Math.max((b && b.height) || 600, 280), wa.height);
  const x = b && b.x >= 0 ? wa.x + Math.min(b.x, wa.width - w) : wa.x + wa.width - w - MARGIN;
  const y = b && b.y >= 0 ? wa.y + Math.min(b.y, wa.height - h) : wa.y + Math.round((wa.height - h) / 2);
  return { x, y, width: w, height: h };
}

function layoutDashView() {
  if (!dashWin || !dashView) return;
  const [w, h] = dashWin.getContentSize();
  dashView.setBounds({ x: 0, y: DASH_HEAD, width: w, height: Math.max(0, h - DASH_HEAD) });
}

function createDashWin() {
  dashWin = new BrowserWindow({
    title: 'HA Overlay – Dashboard', // window rules (e.g. KDE) can match this
    ...dashBounds(),
    minWidth: 360,
    minHeight: 280,
    show: false,
    frame: false,
    backgroundColor: '#12161d',
    resizable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: settings.dashboard.onTop,
    icon: path.join(ASSETS, 'icon.png'),
    webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true },
  });
  dashWin.on('page-title-updated', (e) => e.preventDefault());
  dashWin.loadFile(path.join(RENDERER, 'dashboard.html'));

  // Home Assistant's own page, in a session of its own that lives only in memory.
  dashView = new WebContentsView({ webPreferences: { partition: 'ha-overlay-dashboard', contextIsolation: true, sandbox: true } });
  dashView.setBackgroundColor('#12161d');
  dashWin.contentView.addChildView(dashView);
  layoutDashView();
  const wc = dashView.webContents;
  // Links to anywhere but Home Assistant open in the browser.
  const own = (u) => { try { return new URL(u).origin === new URL(dashBase()).origin; } catch { return false; } };
  wc.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  wc.on('will-navigate', (e, url) => { if (!own(url)) { e.preventDefault(); if (/^https?:/i.test(url)) shell.openExternal(url); } });
  wc.on('did-finish-load', () => { applyKiosk(); if (!wc.getURL().endsWith('/manifest.json')) sendDashState(); });
  wc.on('did-navigate-in-page', () => { applyKiosk(); sendDashState(); });
  wc.on('did-fail-load', (_e, code, desc, url, isMain) => {
    if (isMain && code !== -3) send(dashWin, 'dash:error', `Couldn’t open Home Assistant (${desc || code}).`);
  });

  dashWin.on('resize', () => { layoutDashView(); saveDashBounds(); });
  dashWin.on('move', () => saveDashBounds());
  dashWin.on('blur', () => { if (settings.dashboard.closeOnBlur && !dashWin.webContents.isDevToolsFocused()) hideDashboard(); });
  dashWin.on('closed', () => { dashWin = null; dashView = null; });
}

function saveDashBounds() {
  clearTimeout(dashSaveTimer);
  dashSaveTimer = setTimeout(() => {
    if (!dashWin || dashWin.isDestroyed()) return;
    const b = dashWin.getBounds();
    const d = screen.getDisplayMatching(b);
    settings.dashboard.bounds = { displayId: d.id, x: b.x - d.workArea.x, y: b.y - d.workArea.y, width: b.width, height: b.height };
    store.save(settings);
  }, 500);
}

/** Sign the page in with the app's token, then open the dashboard. */
async function loadDashboard() {
  if (!dashView) return;
  const t = token();
  if (!t) { send(dashWin, 'dash:error', 'Add your access token in Settings first.'); return; }
  const base = dashBase();
  const wc = dashView.webContents;
  send(dashWin, 'dash:loading', true);
  try {
    // Home Assistant keeps its sign-in in the page's storage: set it on its own address first.
    await wc.loadURL(base + '/manifest.json');
    const tokens = { access_token: t, token_type: 'Bearer', expires_in: 1800, hassUrl: base, clientId: base + '/', expires: Date.now() + 10 * 365 * 86400e3, refresh_token: '' };
    await wc.executeJavaScript(`localStorage.setItem('hassTokens', ${JSON.stringify(JSON.stringify(tokens))});`
      + (settings.dashboard.kiosk ? `localStorage.setItem('dockedSidebar', '"always_hidden"');` : `localStorage.removeItem('dockedSidebar');`), true);
    await wc.loadURL(dashUrl());
  } catch (e) {
    send(dashWin, 'dash:error', `Couldn’t open Home Assistant: ${(e && e.message) || e}`);
  } finally {
    send(dashWin, 'dash:loading', false);
    sendDashState();
  }
}

/**
 * Kiosk: hide Home Assistant's own header (we have ours). Its page is built from nested shadow
 * roots, so look for the dashboard's header for a few seconds after each load and hide it.
 */
function applyKiosk() {
  if (!dashView || !settings.dashboard.kiosk) return;
  dashView.webContents.executeJavaScript(`(() => {
    const find = (root, sel, depth = 0) => {
      if (!root || depth > 12) return null;
      const hit = root.querySelector && root.querySelector(sel);
      if (hit) return hit;
      for (const el of root.querySelectorAll ? root.querySelectorAll('*') : []) {
        if (el.shadowRoot) { const r = find(el.shadowRoot, sel, depth + 1); if (r) return r; }
      }
      return null;
    };
    let tries = 0;
    const t = setInterval(() => {
      const hui = find(document, 'hui-root');
      const sr = hui && hui.shadowRoot;
      if (sr) {
        for (const h of sr.querySelectorAll('.header, app-header, .toolbar')) h.style.display = 'none';
        const view = sr.querySelector('#view, hui-view-container');
        if (view) { view.style.paddingTop = '0'; view.style.minHeight = '100vh'; }
        if (!sr.getElementById('hao-kiosk')) {
          const st = document.createElement('style');
          st.id = 'hao-kiosk';
          st.textContent = '.header,app-header,.toolbar{display:none!important} #view,hui-view-container{padding-top:0!important;margin-top:0!important}';
          sr.appendChild(st);
        }
      }
      if (++tries > 40) clearInterval(t);
    }, 250);
  })();`, true).catch(() => {});
}

async function dashViews(url_path) {
  if (!ha || !ha.connected) return [];
  try {
    const cfg = await ha.call({ type: 'lovelace/config', ...(url_path ? { url_path } : {}) });
    return ((cfg && cfg.views) || []).map((v, i) => ({ path: v.path || String(i), title: v.title || v.path || `View ${i + 1}` }));
  } catch {
    return []; // a dashboard made by a strategy, or not loaded yet: no list of views
  }
}

async function sendDashState() {
  if (!dashWin) return;
  const d = settings.dashboard;
  let current = d.view;
  try {
    const u = new URL(dashView.webContents.getURL());
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts[0] === (d.url_path || 'lovelace')) current = parts[1] || '';
  } catch {}
  send(dashWin, 'dash:state', { views: await dashViews(d.url_path), view: current, onTop: d.onTop, accent: appAccent(settings), title: d.title || '' });
}

function showDashboard() {
  if (!token()) { openSettings('connection'); return; }
  if (!dashWin) createDashWin();
  dashWin.setAlwaysOnTop(!!settings.dashboard.onTop, 'floating');
  dashWin.show();
  dashWin.focus();
  const wanted = dashUrl();
  const now = dashView.webContents.getURL();
  if (!now || !now.startsWith(dashBase()) || now.endsWith('/manifest.json') || dashWin._loadedFor !== wanted) {
    dashWin._loadedFor = wanted;
    loadDashboard();
  } else {
    sendDashState();
  }
}

function hideDashboard() {
  if (dashWin && !dashWin.isDestroyed()) dashWin.hide();
}

function toggleDashboard() {
  if (dashVisible()) hideDashboard();
  else showDashboard();
}

ipcMain.handle('dash:list', async () => {
  if (!ha || !ha.connected) return { dashboards: [], views: [] };
  let list = [];
  try { list = await ha.call({ type: 'lovelace/dashboards/list' }); } catch {}
  const dashboards = [{ url_path: '', title: 'Overview (default)' },
    ...list.filter((d) => d.mode !== 'yaml' || d.url_path).map((d) => ({ url_path: d.url_path, title: d.title || d.url_path }))];
  return { dashboards };
});
ipcMain.handle('dash:views', (_e, url_path) => dashViews(typeof url_path === 'string' ? url_path : ''));
ipcMain.on('dash:goView', (_e, view) => {
  if (!dashView || typeof view !== 'string' || !/^[a-z0-9_-]{0,64}$/i.test(view)) return;
  dashView.webContents.loadURL(dashUrl({ ...settings.dashboard, view }));
});
ipcMain.on('dash:reload', () => { if (dashView) dashView.webContents.reload(); });
ipcMain.on('dash:close', () => hideDashboard());
ipcMain.on('dash:openBrowser', () => {
  const u = dashView && dashView.webContents.getURL();
  shell.openExternal(u && /^https?:/.test(u) && !u.endsWith('/manifest.json') ? u : dashUrl());
});
ipcMain.on('dash:onTop', (_e, v) => {
  settings.dashboard.onTop = !!v;
  store.save(settings);
  if (dashWin) dashWin.setAlwaysOnTop(!!v, 'floating');
  sendDashState();
});
ipcMain.on('settings:dashTest', (_e, incoming) => {
  const next = cleanSettings(incoming).dashboard;
  settings.dashboard = { ...settings.dashboard, url_path: next.url_path, view: next.view, kiosk: next.kiosk };
  if (dashWin) dashWin._loadedFor = '';
  showDashboard();
});

// ---------------------------------------------------------------------------- Music Assistant library

let maEntry = null; // { id, at }
async function maEntryId() {
  if (maEntry && Date.now() - maEntry.at < 600000) return maEntry.id;
  const entries = await ha.call({ type: 'config_entries/get', domain: 'music_assistant' });
  const e = (entries || []).find((x) => x.state === 'loaded') || (entries || [])[0];
  maEntry = { id: e ? e.entry_id : null, at: Date.now() };
  return maEntry.id;
}
const maPlayers = new Map(); // entity -> is it a Music Assistant player
async function isMaPlayer(id) {
  if (maPlayers.has(id)) return maPlayers.get(id);
  let yes = false;
  try { yes = (await ha.call({ type: 'config/entity_registry/get', entity_id: id })).platform === 'music_assistant'; } catch {}
  maPlayers.set(id, yes);
  return yes;
}
ipcMain.handle('media:libraryAvailable', async (_e, id) => {
  if (!ha || !ha.connected || !mediaCfg().players.includes(id)) return false;
  return (await isMaPlayer(id)) && !!(await maEntryId().catch(() => null));
});
ipcMain.handle('media:library', async (_e, { kind, search }) => {
  if (!ha || !ha.connected) throw new Error('Not connected to Home Assistant');
  const entry = await maEntryId();
  if (!entry) throw new Error('Music Assistant isn’t set up in Home Assistant');
  const types = kind === 'favorites' ? ['playlist', 'album', 'artist', 'track', 'radio'] : [kind];
  if (!types.every((t) => ['playlist', 'album', 'artist', 'track', 'radio'].includes(t))) return [];
  const all = [];
  for (const t of types) {
    const r = await ha.call({
      type: 'call_service', domain: 'music_assistant', service: 'get_library', return_response: true,
      service_data: {
        config_entry_id: entry, media_type: t, limit: kind === 'favorites' ? 25 : 60, order_by: 'name',
        ...(kind === 'favorites' ? { favorite: true } : {}),
        ...(search ? { search: String(search).slice(0, 80) } : {}),
      },
    });
    const items = (r && r.response && r.response.items) || [];
    for (const it of items) {
      all.push({
        uri: String(it.uri || ''),
        media_type: String(it.media_type || t),
        name: String(it.name || ''),
        sub: [it.media_type || t, (it.artists || []).map((x) => x.name).join(', ') || (it.owner || '')].filter(Boolean).join(' · '),
        image: typeof it.image === 'string' ? it.image : (it.image && it.image.path) || '',
      });
    }
  }
  return all.filter((x) => x.uri && x.name);
});
ipcMain.handle('media:libraryImage', async (_e, url) => (ha ? ha.image(url).catch(() => '') : ''));
ipcMain.handle('media:playItem', async (_e, { entity_id, uri, media_type }) => {
  if (!ha || !mediaCfg().players.includes(entity_id)) return false;
  await ha.call({
    type: 'call_service', domain: 'music_assistant', service: 'play_media',
    target: { entity_id }, service_data: { media_id: String(uri), media_type: String(media_type) },
  });
  return true;
});

ipcMain.on('media:select', (_e, id) => {
  if (typeof id !== 'string' || !mediaCfg().players.includes(id)) return;
  settings.media.last = id;
  store.save(settings);
  pushMedia();
});
ipcMain.on('media:action', (_e, msg) => {
  if (!msg || !ha || !mediaCfg().players.includes(msg.entity_id)) return;
  const current = media.describe(msg.entity_id, ha.states[msg.entity_id]);
  const svc = media.serviceFor(msg.action, msg.value, current);
  if (svc) ha.callService('media_player', svc[0], msg.entity_id, svc[1]).catch(() => {});
});
// Dragging the card moves the window and remembers the spot (as the timers do).
ipcMain.on('media:dragStart', () => {
  if (!mediaWin) return;
  const b = mediaWin.getBounds();
  const c = screen.getCursorScreenPoint();
  mw.drag = { cx: c.x, cy: c.y, x: b.x, y: b.y };
});
ipcMain.on('media:drag', () => {
  const d = mw.drag;
  if (!d || !mediaWin) return;
  const c = screen.getCursorScreenPoint();
  mediaWin.setPosition(Math.round(d.x + c.x - d.cx), Math.round(d.y + c.y - d.cy));
});
ipcMain.on('media:dragEnd', (_e, info) => {
  if (!mw.drag) return;
  mw.drag = null;
  if (!mediaWin || !(info && info.moved)) return;
  const b = mediaWin.getBounds();
  const card = { x: b.x + MEDIA_PAD, y: b.y + MEDIA_PAD, width: Math.max(1, b.width - 2 * MEDIA_PAD), height: Math.max(1, b.height - 2 * MEDIA_PAD) };
  const d = screen.getDisplayMatching(card);
  settings.media.placement = { displayId: d.id, x: Math.max(0, card.x - d.workArea.x), y: Math.max(0, card.y - d.workArea.y) };
  store.save(settings);
  if (settingsWin) send(settingsWin, 'settings:mediaPlacement', settings.media.placement);
  if (mw.lastSize) placeMediaWin(mw.lastSize);
});
ipcMain.on('settings:mediaTest', (_e, incoming) => showMedia(cleanSettings(incoming).media));
// Settings changed how it looks (picture, zoom, opacity, colour): redraw an open player without taking focus.
ipcMain.on('settings:mediaLook', (_e, incoming) => {
  if (!mw.visible) return;
  mw.cfg = cleanSettings(incoming).media;
  pushMedia();
});
ipcMain.handle('media:addWallpaper', () => wallpapers.add(settingsWin));
ipcMain.handle('media:wallpaperData', (_e, file) => wallpapers.dataUrl(file));

function registerMediaHotkey(accel) {
  if (registeredMediaHotkey) {
    try { globalShortcut.unregister(registeredMediaHotkey); } catch {}
    registeredMediaHotkey = null;
  }
  if (!accel || Object.values(registeredHotkeys).includes(accel)) return !accel;
  try {
    const ok = globalShortcut.register(accel, toggleMedia);
    if (ok) registeredMediaHotkey = accel;
    return ok;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------- hotkey

/** (Re)register the camera / camera+controls / controls shortcuts; returns the views that failed. */
function registerHotkeys(hotkeys) {
  for (const v of HOTKEY_VIEWS) {
    if (registeredHotkeys[v]) {
      try { globalShortcut.unregister(registeredHotkeys[v]); } catch {}
      delete registeredHotkeys[v];
    }
  }
  const failed = [];
  for (const v of HOTKEY_VIEWS) {
    const accel = hotkeys && hotkeys[v];
    if (!accel || Object.values(registeredHotkeys).includes(accel)) continue;
    try {
      if (globalShortcut.register(accel, () => (v === 'dashboard' ? toggleDashboard() : toggleView(v)))) registeredHotkeys[v] = accel;
      else failed.push(v);
    } catch {
      failed.push(v);
    }
  }
  return failed;
}

function prettyAccel(a) {
  if (!a) return '';
  return a
    .replace(/CommandOrControl/g, isMac ? '⌘' : 'Ctrl')
    .replace(/Command/g, '⌘')
    .replace(/Control/g, isMac ? '⌃' : 'Ctrl')
    .replace(/Alt/g, isMac ? '⌥' : 'Alt')
    .replace(/Shift/g, isMac ? '⇧' : 'Shift')
    .replace(/Super/g, isLinux ? 'Super' : 'Win');
}

// ---------------------------------------------------------------------------- settings window

function openSettings(section) {
  if (settingsWin) {
    settingsWin.show();
    settingsWin.focus();
    if (section) send(settingsWin, 'settings:goto', section);
    return;
  }
  settingsWin = new BrowserWindow({
    width: 980,
    height: 780,
    minWidth: 760,
    minHeight: 560,
    title: 'HA Overlay – Settings',
    backgroundColor: '#0f1116',
    autoHideMenuBar: true,
    icon: path.join(ASSETS, 'icon.png'),
    show: false,
    webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true },
  });
  settingsWin.setMenu(null);
  settingsWin.loadFile(path.join(RENDERER, 'settings.html'), section ? { hash: section } : undefined);
  settingsWin.once('ready-to-show', () => settingsWin.show());
  settingsWin.webContents.on('will-prevent-unload', (e) => {
    const choice = dialog.showMessageBoxSync(settingsWin, {
      type: 'question',
      buttons: ['Discard changes', 'Keep editing'],
      defaultId: 1,
      cancelId: 1,
      message: 'You have unsaved changes.',
      detail: 'Close Settings without saving them?',
    });
    if (choice === 0) e.preventDefault();
  });
  settingsWin.on('closed', () => {
    settingsWin = null;
    registerHotkeys(settings.hotkeys); // in case recording paused them
    registerMediaHotkey(settings.media.hotkey);
    if (isMac) app.dock && app.dock.hide();
  });
  if (isMac && app.dock) app.dock.show();
}

function displaysInfo() {
  const primary = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays().map((d, i) => ({
    id: d.id,
    index: i + 1,
    label: d.label || '',
    width: d.size.width,
    height: d.size.height,
    scale: d.scaleFactor,
    primary: d.id === primary,
  }));
}

ipcMain.handle('settings:get', () => ({
  settings: store.publicCopy(settings),
  displays: displaysInfo(),
  platform: process.platform,
  status: haStatus,
  version: app.getVersion(),
  openAtLogin: getOpenAtLogin(),
  hotkeyRegistered: Object.keys(registeredHotkeys).length > 0,
  wayland: waylandSession,
  update: updater.state,
  updateMode: updater.mode,
  installsInApp: updater.installsInApp,
}));

ipcMain.handle('update:check', () => updater.check());
ipcMain.on('update:install', () => updater.install());

ipcMain.handle('settings:entities', async (_e, { haUrl, token: t }) => {
  const useToken = t || token();
  if (!useToken) throw new Error('Enter an access token first.');
  // Same address and token as the running connection: ask it (it may be on the remote address).
  const same = (!haUrl || haUrl.replace(/\/+$/, '') === settings.haUrl) && (!t || t === token());
  let states;
  if (same && ha && ha.connected) {
    states = await ha.call({ type: 'get_states' });
  } else {
    try {
      states = await HaClient.fetchStates(haUrl || settings.haUrl, useToken);
    } catch (e) {
      if (!settings.haUrlRemote || /rejected/.test(String(e && e.message))) throw e;
      states = await HaClient.fetchStates(settings.haUrlRemote, useToken);
    }
  }
  return states.map((st) => ({
    entity_id: st.entity_id,
    name: (st.attributes && st.attributes.friendly_name) || st.entity_id,
    domain: controls.domainOf(st.entity_id),
    state: st.state,
    icon: controls.iconFor(st.entity_id, st),
    controllable: !!controls.KINDS[controls.domainOf(st.entity_id)],
    // For alerts: the states it can have, and what kind of thing it is.
    options: Array.isArray(st.attributes && st.attributes.options) ? st.attributes.options.slice(0, 40).map(String) : undefined,
    device_class: (st.attributes && st.attributes.device_class) || undefined,
    unit: (st.attributes && st.attributes.unit_of_measurement) || undefined,
  })).sort((a, b) => a.name.localeCompare(b.name));
});

// The Home Assistant Link (Nabu Casa) remote address, if remote access is on.
ipcMain.handle('settings:detectRemote', async () => {
  if (!ha || !ha.connected) throw new Error('Connect to Home Assistant first');
  let st;
  try { st = await ha.call({ type: 'cloud/status' }); } catch { return ''; }
  if (!st || !st.logged_in || !st.remote_domain) return '';
  if (st.prefs && st.prefs.remote_enabled === false) return '';
  return 'https://' + String(st.remote_domain).replace(/^https?:\/\//, '');
});

ipcMain.handle('settings:iconFor', (_e, { entity_id, icon }) => controls.iconFor(entity_id, null, icon));

function cleanAlerts(list) {
  const ent = /^[a-z_]+\.[a-z0-9_]+$/;
  return (Array.isArray(list) ? list : []).filter((a) => a && ent.test(String(a.entity_id))).slice(0, 50).map((a) => ({
    id: /^[a-z0-9]{4,24}$/.test(String(a.id)) ? String(a.id) : Math.random().toString(36).slice(2, 10),
    name: String(a.name || '').slice(0, 60),
    entity_id: String(a.entity_id),
    when: ['to', 'up', 'any'].includes(a.when) ? a.when : 'to',
    to: String(a.to ?? '').slice(0, 80),
    title: String(a.title || '').slice(0, 120),
    message: String(a.message || '').slice(0, 300),
    phone: [...new Set((Array.isArray(a.phone) ? a.phone : []).filter((p) => /^mobile_app_[a-z0-9_]+$/.test(String(p))))],
    always: !!a.always,
    enabled: a.enabled !== false,
  })).filter((a) => a.when !== 'to' || a.to);
}

function cleanSettings(incoming) {
  const s = store.merge(store.DEFAULTS, { ...settings, ...incoming });
  s.haUrl = String(s.haUrl || '').trim().replace(/\/+$/, '');
  s.haUrlRemote = /^https?:\/\/[^\s]+$/i.test(String(s.haUrlRemote || '').trim()) ? String(s.haUrlRemote).trim().replace(/\/+$/, '') : '';
  s.connectionNotices = s.connectionNotices !== false;
  const ht = s.haTheme || {};
  s.haTheme = { match: !!ht.match, name: String(ht.name || '').slice(0, 80), keepAccent: !!ht.keepAccent };
  s.controls = (s.controls || [])
    .filter((c) => c && typeof c.entity_id === 'string' && /^[a-z_]+\.[a-z0-9_]+$/.test(c.entity_id))
    .map((c) => ({ entity_id: c.entity_id, name: String(c.name || '').slice(0, 40), icon: String(c.icon || ''), page: String(c.page || '').slice(0, 30) }));
  s.controlPages = [...new Set((Array.isArray(s.controlPages) ? s.controlPages : []).map((p) => String(p).trim().slice(0, 30)).filter(Boolean))].slice(0, 8);
  if (!s.controlPages.length) s.controlPages = ['Home'];
  for (const c of s.controls) if (!s.controlPages.includes(c.page)) c.page = s.controlPages[0];
  s.controlsColumns = Math.max(1, Math.min(8, parseInt(s.controlsColumns, 10) || 4));
  s.controlsWindow = s.controlsWindow === 'separate' ? 'separate' : 'together';
  s.alerts = cleanAlerts(s.alerts);
  s.haMessages = s.haMessages !== false;
  s.historyKeep = s.historyKeep !== false;
  const dd = store.DEFAULTS.dnd;
  const d = s.dnd || {};
  const hhmm = (v, def) => (/^([01]?\d|2[0-3]):[0-5]\d$/.test(String(v)) ? String(v).padStart(5, '0') : def);
  s.dnd = {
    enabled: !!d.enabled,
    from: hhmm(d.from, dd.from),
    to: hhmm(d.to, dd.to),
    days: [...new Set((Array.isArray(d.days) ? d.days : dd.days).map(Number).filter((n) => n >= 0 && n <= 6))].sort(),
    follow: [...new Set((Array.isArray(d.follow) ? d.follow : []).filter((x) => /^(sensor|binary_sensor|switch|input_boolean)\.[a-z0-9_]+$/.test(String(x))))].slice(0, 10),
    until: settings.dnd ? settings.dnd.until || 0 : 0, // set from the tray, not Settings
    holdRings: d.holdRings !== false,
    holdAlerts: d.holdAlerts !== false,
    holdPhone: !!d.holdPhone,
  };
  s.trayClick = ['camera', 'both', 'controls', 'media', 'dashboard'].includes(s.trayClick) ? s.trayClick : 'both';
  const keyOk = (v) => typeof v === 'string' && v.length < 60;
  const seen = new Set();
  const hk = {};
  for (const v of HOTKEY_VIEWS) {
    const a = keyOk((s.hotkeys || {})[v]) ? s.hotkeys[v] : '';
    hk[v] = a && !seen.has(a) ? a : ''; // one key, one view
    if (a) seen.add(a);
  }
  s.hotkeys = hk;
  const db = s.dashboard || {};
  const slug = (v) => (typeof v === 'string' && /^[a-z0-9_-]{0,64}$/i.test(v) ? v : '');
  s.dashboard = {
    url_path: slug(db.url_path), view: slug(db.view), kiosk: db.kiosk !== false, onTop: db.onTop !== false,
    closeOnBlur: !!db.closeOnBlur, bounds: (settings.dashboard && settings.dashboard.bounds) || null, // kept by moving the window
  };
  // Kept by dragging the window; Settings can only put it back next to the camera.
  const cp = s.controlsPlacement || {};
  s.controlsPlacement = cp.x === -1 && cp.y === -1
    ? { displayId: null, x: -1, y: -1 }
    : { displayId: null, x: -1, y: -1, ...(settings.controlsPlacement || {}) };
  const ent = (v) => (typeof v === 'string' && /^[a-z_]+\.[a-z0-9_]+$/.test(v.trim()) ? v.trim() : '');
  s.cameras = (s.cameras || []).slice(0, 4).map((c) => ({
    camera: ent(c.camera),
    trigger: ent(c.trigger),
    title: String(c.title || 'Camera').slice(0, 40),
    aspect: Array.isArray(c.aspect) && c.aspect[0] > 0 && c.aspect[1] > 0 ? [c.aspect[0], c.aspect[1]] : [3, 4],
    chime: typeof c.chime === 'string' ? c.chime : 'default',
    live: c.live === 'pictures' ? 'pictures' : 'auto',
    still: /^(camera|image)\./.test(ent(c.still)) ? ent(c.still) : '',
  }));
  if (!s.cameras.length) s.cameras = JSON.parse(JSON.stringify(store.DEFAULTS.cameras));
  s.customSounds = (s.customSounds || []).slice(0, 12)
    .filter((c) => c && /^custom-[a-z0-9]+$/.test(c.id) && /^custom-[a-z0-9]+\.(mp3|ogg|wav)$/.test(c.file))
    .map((c) => ({ id: c.id, name: String(c.name || 'Sound').slice(0, 40), file: c.file }));
  const soundIds = new Set([...sounds.BUILT_IN.map((b) => b.id), ...s.customSounds.map((c) => c.id)]);
  if (!soundIds.has(s.chimeSound)) s.chimeSound = 'dingdong';
  const vol = parseInt(s.chimeVolume, 10);
  s.chimeVolume = Number.isFinite(vol) ? Math.max(0, Math.min(100, vol)) : 80;
  s.cameras.forEach((c) => {
    if (!(c.chime === 'none' || c.chime === 'default' || soundIds.has(c.chime))) c.chime = 'default';
  });
  s.showSeconds = Math.max(5, Math.min(600, parseInt(s.showSeconds, 10) || 60));
  if (!/^#[0-9a-f]{6}$/i.test(s.accent)) s.accent = store.DEFAULTS.accent;
  if (!(s.frameStyle in FRAMES)) s.frameStyle = store.DEFAULTS.frameStyle;
  if (!['none', 'soft', 'strong'].includes(s.shadowStrength)) s.shadowStrength = store.DEFAULTS.shadowStrength;
  s.cameraNotices = s.cameraNotices !== false;
  delete s.waylandMode;
  delete s.xwaylandFailed;
  if (!['tray', 'notify', 'settings'].includes(s.startMode)) s.startMode = 'tray';
  if (!['auto', 'notify', 'manual', 'off'].includes(s.updatePolicy)) s.updatePolicy = store.DEFAULTS.updatePolicy;
  s.updateEvery = Number(s.updateEvery);
  if (!EVERY_HOURS.includes(s.updateEvery)) s.updateEvery = store.DEFAULTS.updateEvery;
  s.lastUpdateCheck = settings.lastUpdateCheck || 0; // kept by the updater, not by the Settings window
  const td = store.DEFAULTS.timers;
  const t = s.timers;
  const pick = (v, ok, d) => (ok.includes(v) ? v : d);
  t.enabled = t.enabled !== false;
  t.sources = (t.sources || []).filter((x) => typeof x === 'string' && /^(timer_list|timer)\.[a-z0-9_]+$/.test(x)).slice(0, 50);
  t.show = pick(t.show, ['countdown', 'finished'], td.show);
  t.theme = pick(t.theme, ['flip', 'glass', 'led', 'nixie', 'ring', 'dial'], td.theme);
  t.size = pick(t.size, ['small', 'medium', 'large'], td.size);
  t.digitColor = /^#[0-9a-f]{6}$/i.test(t.digitColor || '') ? t.digitColor.toLowerCase() : '';
  t.animation = pick(t.animation, ['none', 'pulse', 'fireworks', 'wave', 'ripples', 'shake', 'rainbow'], td.animation);
  t.animateWhen = pick(t.animateWhen, ['always', 'muted'], td.animateWhen);
  if (!(t.sound === 'none' || soundIds.has(t.sound))) t.sound = td.sound;
  const tv = parseInt(t.volume, 10);
  t.volume = Number.isFinite(tv) ? Math.max(0, Math.min(100, tv)) : 80;
  t.repeat = t.repeat !== false;
  t.clearInHa = t.clearInHa !== false;
  t.notify = !!t.notify;
  t.placement = { ...td.placement, ...(t.placement || {}) };
  if (t.placement.card) t.placement.card = true; else delete t.placement.card;
  const md = store.DEFAULTS.media;
  const m = s.media;
  m.players = [...new Set((Array.isArray(m.players) ? m.players : []).filter((id) => /^media_player\.[a-z0-9_]+$/.test(id)))].slice(0, 12);
  m.last = settings.media.last || ''; // kept by the player's picker
  m.accent = m.accent === 'art' || /^#[0-9a-f]{6}$/i.test(m.accent || '') ? m.accent : '';
  m.hotkey = typeof m.hotkey === 'string' && m.hotkey.length < 60 ? m.hotkey : '';
  if (Object.values(s.hotkeys).includes(m.hotkey)) m.hotkey = '';
  m.closeOnBlur = m.closeOnBlur !== false;
  m.toast = !!m.toast;
  m.coverLookup = ['missing', 'always', 'off'].includes(m.coverLookup) ? m.coverLookup : 'missing';
  const wp = m.wallpaper || {};
  const num = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
  m.wallpaper = {
    source: ['blur', 'art', 'picture'].includes(wp.source) ? wp.source : 'blur',
    file: wallpapers.valid(wp.file) ? wp.file : '',
    zoom: num(wp.zoom, 100, 300, 100),
    opacity: num(wp.opacity, 0, 100, 60),
  };
  // Kept by dragging the player; Settings can only put it back in the corner.
  const asked = m.placement || {};
  m.placement = asked.x === -1 && asked.y === -1 ? { ...md.placement } : { ...md.placement, ...(settings.media.placement || {}) };
  delete s.autoUpdate;
  s.tokenEnc = settings.tokenEnc;
  s.tokenPlain = settings.tokenPlain;
  delete s.hasToken;
  return s;
}

ipcMain.handle('settings:save', async (_e, { settings: incoming, token: newToken, openAtLogin }) => {
  return applySettings(cleanSettings(incoming), { newToken, openAtLogin });
});

/** Save and use new settings (from the Settings window, or an imported file). */
async function applySettings(next, { newToken, openAtLogin }) {
  const alertsBefore = settings.alerts || [];
  if (newToken) store.setToken(next, newToken.trim());

  const reconnect = next.haUrl !== settings.haUrl || next.haUrlRemote !== settings.haUrlRemote || newToken || !ha;
  settings = next;
  store.save(settings);
  sounds.tidy(settings);
  wallpapers.tidy(settings);
  setOpenAtLogin(!!openAtLogin);

  registerMediaHotkey(null); // so the views can take a key the media player had
  const failed = registerHotkeys(settings.hotkeys);
  if (!registerMediaHotkey(settings.media.hotkey)) failed.push('media');
  const hotkeyOk = !failed.length;
  if (mw.visible) pushMedia();
  updater.setPolicy(settings.updatePolicy, settings.updateEvery);
  timers.configure(settings.timers);
  if (reconnect) startHa();
  else {
    refreshTheme();
    if (ha) ha.setWatch(watchList()).then(() => timers.refreshAll());
  }
  endTimerPreview();
  renderTimers();
  buildTrayMenu();
  const automationProblems = JSON.stringify(alertsBefore) === JSON.stringify(settings.alerts)
    ? [] : await syncAlertAutomations(alertsBefore, settings.alerts);
  return { ok: true, hotkeyOk, failedHotkeys: failed, automationProblems };
}

// ---------------------------------------------------------------------------- export / import

const EXPORT_FORMAT = 'ha-overlay-settings';
const userFile = (folder, name) => path.join(app.getPath('userData'), folder, name);

ipcMain.handle('settings:export', async () => {
  const ask = await dialog.showMessageBox(settingsWin, {
    type: 'question', buttons: ['Export…', 'Cancel'], defaultId: 0, cancelId: 1,
    title: 'Export settings', message: 'Export your settings to a file',
    detail: 'Saves everything – cameras, quick controls, alerts, shortcuts, sounds and pictures – to one file you can import on another computer. Settings not shown here, like window positions, come too.',
    checkboxLabel: 'Include the access token (anyone with the file could then control your Home Assistant)',
    checkboxChecked: false,
  });
  if (ask.response !== 0) return { ok: false };
  const r = await dialog.showSaveDialog(settingsWin, {
    title: 'Export settings',
    defaultPath: path.join(app.getPath('documents'), `HA Overlay settings (${os.hostname()}).json`),
    filters: [{ name: 'HA Overlay settings', extensions: ['json'] }],
  });
  if (r.canceled || !r.filePath) return { ok: false };
  const copy = store.publicCopy(settings);
  delete copy.hasToken;
  const files = {};
  const add = (folder, name) => {
    try { files[`${folder}/${name}`] = fs.readFileSync(userFile(folder, name)).toString('base64'); } catch {}
  };
  for (const c of settings.customSounds || []) add('sounds', c.file);
  if (settings.media.wallpaper && settings.media.wallpaper.file) add('wallpapers', settings.media.wallpaper.file);
  const out = {
    format: EXPORT_FORMAT, version: app.getVersion(), exported: new Date().toISOString(), from: os.hostname(),
    settings: copy, files,
    ...(ask.checkboxChecked && token() ? { token: token() } : {}),
  };
  fs.writeFileSync(r.filePath, JSON.stringify(out, null, 1));
  return { ok: true, file: r.filePath, withToken: !!out.token };
});

ipcMain.handle('settings:import', async () => {
  const r = await dialog.showOpenDialog(settingsWin, {
    title: 'Import settings', properties: ['openFile'],
    filters: [{ name: 'HA Overlay settings', extensions: ['json'] }],
  });
  if (r.canceled || !r.filePaths.length) return { ok: false };
  let data;
  try {
    if (fs.statSync(r.filePaths[0]).size > 60 * 1024 * 1024) throw new Error('too big');
    data = JSON.parse(fs.readFileSync(r.filePaths[0], 'utf8'));
  } catch {
    throw new Error('That isn’t an HA Overlay settings file.');
  }
  if (!data || data.format !== EXPORT_FORMAT || !data.settings || typeof data.settings !== 'object') {
    throw new Error('That isn’t an HA Overlay settings file.');
  }
  const ok = await dialog.showMessageBox(settingsWin, {
    type: 'question', buttons: ['Import', 'Cancel'], defaultId: 1, cancelId: 1,
    title: 'Import settings',
    message: `Replace your settings with the ones from ${data.from ? `“${String(data.from).slice(0, 60)}”` : 'this file'}?`,
    detail: (data.token ? 'The file includes an access token, which will be used too.' : 'The file has no access token, so your current one is kept.')
      + ' Your current settings are replaced; export them first if you might want them back.',
  });
  if (ok.response !== 0) return { ok: false };
  // Sounds and pictures the settings point at.
  const names = { sounds: /^custom-[a-z0-9]+\.(mp3|ogg|wav)$/, wallpapers: /^media-[a-z0-9]+\.(png|jpe?g|webp|gif)$/ };
  for (const [key, b64] of Object.entries(data.files || {})) {
    const [folder, name] = String(key).split('/');
    if (!names[folder] || !names[folder].test(name || '') || typeof b64 !== 'string') continue;
    try {
      fs.mkdirSync(path.dirname(userFile(folder, name)), { recursive: true });
      fs.writeFileSync(userFile(folder, name), Buffer.from(b64, 'base64'));
    } catch {}
  }
  const incoming = { ...data.settings };
  delete incoming.tokenEnc;
  delete incoming.tokenPlain;
  const next = cleanSettings(incoming);
  // Keep this computer's own token unless the file brings one.
  if (!data.token) { next.tokenEnc = settings.tokenEnc; next.tokenPlain = settings.tokenPlain; }
  await applySettings(next, { newToken: typeof data.token === 'string' ? data.token : '', openAtLogin: getOpenAtLogin() });
  if (settingsWin) settingsWin.reload();
  return { ok: true };
});

ipcMain.on('settings:test', (_e, incoming) => {
  const s = cleanSettings(incoming);
  hideOverlay();
  showOverlay('test', s, { showCamera: liveCams(s).length > 0, showControls: !!s.showControlsOnRing });
  const id = sounds.forCamera(s, camOf(s, ov.camIndex));
  if (id) send(overlayWin, 'overlay:chime', { id, volume: Math.max(0, Math.min(100, s.chimeVolume ?? 80)) / 100 });
  if (ha) ha.setWatch([...new Set([...watchList(), ...s.controls.map((c) => c.entity_id)])]);
});

ipcMain.handle('chime:list', () => sounds.list(settings));
ipcMain.handle('chime:data', (_e, { id, customSounds }) =>
  sounds.dataUrl({ ...settings, customSounds: customSounds || settings.customSounds }, id));
ipcMain.handle('chime:add', (_e, current) => sounds.add(settingsWin, { customSounds: current || [] }));

ipcMain.on('settings:pauseHotkey', () => { registerHotkeys(null); registerMediaHotkey(null); });
ipcMain.on('settings:resumeHotkey', () => { registerHotkeys(settings.hotkeys); registerMediaHotkey(settings.media.hotkey); });

ipcMain.handle('settings:tryHotkey', (_e, accel) => {
  // Check an accelerator can be registered without keeping it.
  if (!accel) return true;
  try {
    const ok = globalShortcut.register(accel, () => {});
    if (ok) globalShortcut.unregister(accel);
    return ok;
  } catch {
    return false;
  }
});

ipcMain.on('settings:identify', () => identifyDisplays());

ipcMain.on('app:openExternal', (_e, url) => {
  if (/^https?:\/\//i.test(String(url))) shell.openExternal(url);
});

ipcMain.handle('settings:position', (_e, incoming) => openPosition(cleanSettings(incoming)));
ipcMain.handle('settings:timerPosition', (_e, incoming) => openPosition(cleanSettings(incoming), 'timers'));

// ---------------------------------------------------------------------------- position frame

let positionResolve = null;

/** The frame for placing the timers: one timer card at its current spot. */
function timerFrameRect(s) {
  const sc = TIMER_SCALE[s.timers.size] || 1;
  // Big enough for the frame's buttons; the timers start at its top-left.
  const width = Math.max(300, Math.round(270 * sc));
  const height = Math.max(220, Math.round(150 * sc));
  const spot = timerCardSpot(s.timers, width);
  const wa = spot.wa;
  return {
    x: Math.max(wa.x, Math.min(spot.x, wa.x + wa.width - width)),
    y: Math.max(wa.y, Math.min(spot.y, wa.y + wa.height - height)),
    width,
    height,
  };
}

function openPosition(s, kind = 'camera') {
  return new Promise((resolve) => {
    if (positionWin) positionWin.close();
    hideOverlay();
    const forTimers = kind === 'timers';
    const r = forTimers ? timerFrameRect(s) : cameraRect(s, liveCams(s)[0] ?? 0);
    positionWin = new BrowserWindow({
      ...r,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      minWidth: forTimers ? r.width : 220,
      minHeight: forTimers ? r.height : 160,
      webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true },
    });
    if (forTimers) positionWin.setResizable(false); // the timers' size comes from Size, not the frame
    const asp = aspectOf(s, liveCams(s)[0] ?? 0);
    if (!forTimers && s.lockAspect && asp[0] > 0) positionWin.setAspectRatio(asp[0] / asp[1]);
    positionWin.setAlwaysOnTop(true, 'screen-saver');
    positionWin.loadFile(path.join(RENDERER, 'position.html'));
    positionResolve = (bounds) => {
      positionResolve = null;
      if (!bounds) resolve(null);
      else resolve(forTimers ? timerPlacementFrom(bounds) : placementFrom(bounds, s));
    };
    positionWin._settings = s;
    positionWin._kind = kind;
    const report = () => send(positionWin, 'position:info', positionInfo());
    positionWin.on('move', report);
    positionWin.on('resize', report);
    positionWin.webContents.on('did-finish-load', report);
    positionWin.on('closed', () => {
      positionWin = null;
      if (positionResolve) positionResolve(null);
    });
  });
}

function positionInfo() {
  if (!positionWin) return null;
  const b = positionWin.getBounds();
  const d = screen.getDisplayMatching(b);
  const all = screen.getAllDisplays();
  const s = positionWin._settings;
  const display = all.findIndex((x) => x.id === d.id) + 1;
  const primary = d.id === screen.getPrimaryDisplay().id;
  if (positionWin._kind === 'timers') {
    return {
      title: 'Timers',
      sizeText: `Display ${display}${primary ? ' (main)' : ''}`,
      hint: 'Drag to move · timers start at the top-left',
      locked: false,
      controlsNote: 'More timers stack downwards',
      accent: appAccent(s),
    };
  }
  return {
    title: 'Doorbell camera',
    sizeText: `${b.width} × ${b.height} · Display ${display}${primary ? ' (main)' : ''}`,
    hint: 'Drag to move · drag the edges to resize',
    locked: !!s.lockAspect,
    controlsNote: s.controls.length ? 'Quick controls appear below this area' : '',
    accent: appAccent(s),
  };
}

function placementFrom(b, s) {
  const d = screen.getDisplayMatching(b);
  const wa = d.workArea;
  const atRight = Math.abs(wa.x + wa.width - (b.x + b.width) - MARGIN) <= 2;
  const atBottom = Math.abs(wa.y + wa.height - (b.y + b.height) - MARGIN) <= 2;
  return {
    displayId: d.id,
    x: atRight && atBottom ? -1 : Math.max(0, b.x - wa.x),
    y: atRight && atBottom ? -1 : Math.max(0, b.y - wa.y),
    width: b.width,
    height: s.lockAspect
      ? Math.round((b.width * aspectOf(s, liveCams(s)[0] ?? 0)[1]) / aspectOf(s, liveCams(s)[0] ?? 0)[0])
      : b.height,
  };
}

ipcMain.on('position:snap', (_e, corner) => {
  if (!positionWin) return;
  const b = positionWin.getBounds();
  const wa = screen.getDisplayMatching(b).workArea;
  const left = corner.includes('left'), top = corner.includes('top');
  positionWin.setBounds({
    ...b,
    x: left ? wa.x + MARGIN : wa.x + wa.width - b.width - MARGIN,
    y: top ? wa.y + MARGIN : wa.y + wa.height - b.height - MARGIN,
  });
});

ipcMain.on('position:done', (_e, save) => {
  if (!positionWin) return;
  const b = positionWin.getBounds();
  const resolve = positionResolve;
  positionResolve = null;
  positionWin.close();
  if (resolve) resolve(save ? b : null);
});

// ---------------------------------------------------------------------------- identify monitors

function identifyDisplays() {
  screen.getAllDisplays().forEach((d, i) => {
    const size = 220;
    const w = new BrowserWindow({
      x: Math.round(d.bounds.x + (d.bounds.width - size) / 2),
      y: Math.round(d.bounds.y + (d.bounds.height - size) / 2),
      width: size,
      height: size,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: false,
      skipTaskbar: true,
      focusable: false,
      alwaysOnTop: true,
      hasShadow: false,
      webPreferences: { contextIsolation: true, sandbox: true },
    });
    w.setAlwaysOnTop(true, 'screen-saver');
    w.loadFile(path.join(RENDERER, 'identify.html'), { query: { n: String(i + 1), accent: appAccent(settings) } });
    w.showInactive();
    setTimeout(() => { if (!w.isDestroyed()) w.close(); }, 2600);
  });
}

// ---------------------------------------------------------------------------- start at login

function linuxAutostartFile() {
  return path.join(app.getPath('home'), '.config', 'autostart', 'ha-overlay.desktop');
}

// Started by "Start when I log in" (rather than by the user) carries this argument, so a
// second copy started at login never brings up Settings on the first one.
const LOGIN_ARG = '--login';
// The Windows Run-key value name. Earlier versions left entries under other names
// (electron.app.HA Overlay before 2.4.0, then the app's ID), which started two copies.
const WIN_LOGIN_NAME = 'HA Overlay';
const WIN_LEGACY_LOGIN_NAMES = ['electron.app.HA Overlay', 'io.github.djsubterrain.haoverlay'];

function winLaunchItems() {
  try { return app.getLoginItemSettings({ args: [LOGIN_ARG] }).launchItems || []; } catch { return []; }
}

function getOpenAtLogin() {
  if (isLinux) return fs.existsSync(linuxAutostartFile());
  if (process.platform === 'win32') {
    return winLaunchItems().some((i) => i.name === WIN_LOGIN_NAME && i.enabled !== false);
  }
  return app.getLoginItemSettings().openAtLogin;
}

function setOpenAtLogin(on) {
  settings.openAtLogin = on;
  if (isLinux) {
    const f = linuxAutostartFile();
    if (on) {
      const exec = process.env.APPIMAGE || process.execPath;
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, `[Desktop Entry]\nType=Application\nName=HA Overlay\nExec="${exec}" ${LOGIN_ARG}\nX-GNOME-Autostart-enabled=true\n`);
    } else if (fs.existsSync(f)) {
      fs.unlinkSync(f);
    }
    return;
  }
  if (process.platform === 'win32') {
    app.setLoginItemSettings({ openAtLogin: on, name: WIN_LOGIN_NAME, path: process.execPath, args: [LOGIN_ARG] });
    return;
  }
  app.setLoginItemSettings({ openAtLogin: on, openAsHidden: true });
}

/** Windows: remove start-at-login entries older versions left behind, keeping the setting. */
function tidyLoginItems() {
  if (process.platform !== 'win32') return;
  const items = winLaunchItems();
  const legacy = items.filter((i) => WIN_LEGACY_LOGIN_NAMES.includes(i.name));
  if (!legacy.length) return;
  const wanted = legacy.some((i) => i.enabled !== false)
    || items.some((i) => i.name === WIN_LOGIN_NAME && i.enabled !== false);
  for (const i of legacy) {
    try { app.setLoginItemSettings({ openAtLogin: false, name: i.name }); } catch { /* leave it */ }
  }
  if (wanted) setOpenAtLogin(true);
}

/** Linux: autostart files from before 2.5.4 have no --login argument. */
function tidyLinuxAutostart() {
  if (!isLinux) return;
  const f = linuxAutostartFile();
  try {
    if (fs.existsSync(f) && !fs.readFileSync(f, 'utf8').includes(LOGIN_ARG)) setOpenAtLogin(true);
  } catch { /* leave it */ }
}

const launchedAtLogin = process.argv.includes(LOGIN_ARG)
  || (isMac && (() => { try { return app.getLoginItemSettings().wasOpenedAtLogin; } catch { return false; } })());

/** What to show once the app is up: per "When it starts at login", or Settings when opened by hand. */
function startUpWindow() {
  if (!token()) { openSettings('connection'); return; }
  // Opened from the Start menu or a shortcut: the user wants to see something.
  if (!launchedAtLogin) { openSettings(); return; }
  const mode = settings.startMode || 'tray';
  if (mode === 'settings') openSettings();
  else if (mode === 'notify' && Notification.isSupported()) {
    const n = new Notification({
      title: 'HA Overlay is running',
      body: isMac ? 'It’s in the menu bar. Click here for Settings.' : 'It’s in the system tray. Click here for Settings.',
      silent: true,
    });
    n.on('click', () => openSettings());
    n.show();
  }
}

// ---------------------------------------------------------------------------- tray

function trayImage() {
  if (isMac) {
    const img = nativeImage.createFromPath(path.join(ASSETS, 'trayTemplate.png'));
    img.setTemplateImage(true);
    return img;
  }
  return nativeImage.createFromPath(path.join(ASSETS, process.platform === 'win32' ? 'tray.ico' : 'tray.png'));
}

function buildTrayMenu() {
  if (!tray) return;
  const hk = (v) => (settings.hotkeys[v] ? `\t${prettyAccel(settings.hotkeys[v])}` : '');
  const u = updater.state;
  const updateItems = ['available', 'ready', 'downloading'].includes(u.status) ? [
    {
      label: u.status === 'downloading' ? `Downloading update… ${u.progress}%`
        : updater.installsInApp ? `Install update (v${u.version})` : `Download update (v${u.version})…`,
      enabled: u.status !== 'downloading',
      click: () => updater.install(),
    },
    { type: 'separator' },
  ] : [];
  const menu = Menu.buildFromTemplate([
    ...updateItems,
    ...(liveCams(settings).length ? liveCams(settings).map((i, n) => ({
      label: 'Show ' + (camOf(settings, i).title || 'camera') + (n === 0 ? hk('camera') : ''),
      click: () => showOverlay('hotkey', settings, { showCamera: true, showControls: false, camIndex: i }),
    })) : [{ label: 'Show camera', enabled: false }]),
    {
      label: 'Camera with quick controls' + hk('both'),
      enabled: liveCams(settings).length > 0 && settings.controls.length > 0,
      click: () => openView('both'),
    },
    {
      label: 'Quick controls' + hk('controls'),
      enabled: settings.controls.length > 0,
      click: () => showOverlay('hotkey', settings, { showCamera: false, showControls: true }),
    },
    {
      label: 'Media player' + (settings.media.hotkey ? `\t${prettyAccel(settings.media.hotkey)}` : ''),
      click: () => toggleMedia(),
    },
    {
      label: 'Dashboard' + hk('dashboard'),
      click: () => toggleDashboard(),
    },
    { type: 'separator' },
    ...missedRingItems(),
    {
      label: quiet() ? 'Do not disturb – on' : 'Do not disturb',
      submenu: [
        { label: dndState().text, enabled: false },
        { label: 'Pause for 1 hour', click: () => pauseDnd(3600e3) },
        { label: 'Pause for 4 hours', click: () => pauseDnd(4 * 3600e3) },
        { label: 'Resume now', enabled: settings.dnd.until > Date.now(), click: () => pauseDnd(0) },
        { type: 'separator' },
        { label: 'Quiet hours…', click: () => openSettings('notifications') },
      ],
    },
    { label: 'History…', click: () => openSettings('history') },
    { type: 'separator' },
    { label: 'Settings…', click: () => openSettings() },
    {
      label: u.status === 'checking' ? 'Checking for updates…' : 'Check for updates',
      enabled: !['checking', 'downloading'].includes(u.status),
      click: () => updater.checkFromTray().catch(() => {}),
    },
    { label: 'Set position…', click: () => openSettings('placement') },
    { type: 'separator' },
    { label: haStatus, enabled: false },
    { label: 'Quit HA Overlay', click: () => app.quit() },
  ]);
  tray.setContextMenu(menu);
}

/** Rings missed during Do not disturb, newest first, until History is opened. */
function missedRingItems() {
  const missed = history.missedRings();
  if (!missed.length) return [];
  const t = (ts) => new Date(ts).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });
  return [{
    label: `Missed rings (${missed.length})`,
    submenu: [
      ...missed.slice(0, 8).map((e) => ({ label: `${e.title} – ${t(e.ts)}`, click: () => openSettings('history') })),
      { type: 'separator' },
      { label: 'Show history…', click: () => openSettings('history') },
    ],
  }];
}

/** A click on the tray icon: opens what Settings › Shortcut says, or closes whatever's open. */
function trayClicked() {
  if (ov.visible || cw.visible || mw.visible || dashVisible()) {
    hideOverlay();
    hideControlsWin();
    hideMedia();
    hideDashboard();
    return;
  }
  const what = settings.trayClick || 'both';
  if (what === 'media') showMedia();
  else if (what === 'dashboard') showDashboard();
  else openView(what);
}

function createTray() {
  tray = new Tray(trayImage());
  tray.setToolTip('HA Overlay');
  if (!isMac) {
    tray.on('click', () => trayClicked());
  }
  buildTrayMenu();
}

// ---------------------------------------------------------------------------- app lifecycle

app.on('second-instance', (_e, argv) => {
  // A second copy started at login (an old duplicate start-up entry, say) shows nothing.
  if (Array.isArray(argv) && argv.includes(LOGIN_ARG)) return;
  openSettings();
});

// Windows only shows notifications (like "update available") for an app with an ID.
if (process.platform === 'win32') app.setAppUserModelId('io.github.djsubterrain.haoverlay');

app.whenReady().then(() => {
  if (isMac && app.dock) app.dock.hide();
  settings = store.load();
  if (settings._importedLegacy) store.save(settings);
  createTray();
  createOverlay();
  createTimerWin();
  timers.configure(settings.timers);
  registerHotkeys(settings.hotkeys);
  registerMediaHotkey(settings.media.hotkey);
  startHa();
  updater.init();
  updater.on('state', (st) => { send(settingsWin, 'update:state', st); buildTrayMenu(); });
  updater.on('openSettings', () => openSettings('about'));
  updater.isBusy = () => ov.visible || tw.visible || !!positionWin;
  updater.lastCheck = () => settings.lastUpdateCheck;
  updater.onChecked = (ts) => { settings.lastUpdateCheck = ts; store.save(settings); };
  updater.setPolicy(settings.updatePolicy, settings.updateEvery);
  tidyLoginItems();
  tidyLinuxAutostart();
  startUpWindow();

  // Tidy up after 2.5.0–2.5.1's XWayland option.
  if (settings.waylandMode || settings.xwaylandFailed) {
    delete settings.waylandMode;
    delete settings.xwaylandFailed;
    store.save(settings);
  }
  try { fs.unlinkSync(path.join(app.getPath('userData'), 'xwayland-trial')); } catch { /* none */ }

  screen.on('display-removed', () => {
    if (ov.visible) hideOverlay();
    if (tw.visible && tw.lastSize) placeTimerWin(tw.lastSize);
  });
});

app.on('window-all-closed', (e) => {
  // Keep running in the tray.
  if (e && e.preventDefault) e.preventDefault();
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  timers.stop();
  if (ha) ha.stop();
});
