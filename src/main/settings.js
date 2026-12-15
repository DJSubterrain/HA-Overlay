'use strict';
const { app, safeStorage } = require('electron');
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  haUrl: 'http://homeassistant.local:8123',
  haUrlRemote: '',          // Home Assistant Link or other remote address, used when haUrl can't be reached
  connectionNotices: true,  // say so when the connection has been lost for a while, and when it's back
  // Colours: match a Home Assistant theme (name '' = Home Assistant's default theme).
  haTheme: { match: false, name: '', keepAccent: false },
  tokenEnc: '',
  tokenPlain: '',
  // Up to 4 cameras. trigger (optional): the entity that pops this camera up,
  // e.g. a doorbell press event or a motion binary_sensor.
  // live: 'auto' tries live video and falls back to pictures; 'pictures' only shows pictures,
  // refreshed every few seconds (for cameras without WebRTC, or ones kept from streaming).
  cameras: [{ camera: '', trigger: '', title: 'Front Door', aspect: [3, 4], chime: 'default', live: 'auto' }],

  // Camera area: offset inside the display's work area. x/y of -1 = bottom-right corner.
  placement: { displayId: null, x: -1, y: -1, width: 360, height: 480 },
  lockAspect: true,

  showSeconds: 60,
  playChime: true,
  chimeSound: 'dingdong',   // built-in id or a custom sound's id
  chimeVolume: 80,
  customSounds: [],         // [{ id, name, file }] copied into userData/sounds
  streamAudio: false,
  showControlsOnRing: true,
  cameraNotices: true,   // say so on the camera when live view isn't available

  controls: [],          // [{ entity_id, name, icon }]
  controlsColumns: 4,
  // Pages of quick controls: names in order; each control's page is one of these (none = the first).
  controlPages: ['Home'],
  // Quick controls in the camera's window ('together') or in a window of their own ('separate'),
  // which has its own window title and position. -1/-1 = next to the camera.
  controlsWindow: 'together',
  // What a click on the tray icon opens: 'camera', 'both' (camera with quick controls), 'controls' or 'media'
  trayClick: 'both',
  controlsPlacement: { displayId: null, x: -1, y: -1 },

  // Global shortcuts: camera alone, camera with quick controls, quick controls alone.
  // (The media player's is media.hotkey.)
  hotkeys: { camera: '', both: 'CommandOrControl+Alt+D', controls: '', dashboard: '' },

  accent: '#4fc3f7',
  frameStyle: 'glow',    // none | minimal | accent | glow | gradient | bezel
  shadowStrength: 'strong', // none | soft | strong
  openAtLogin: false,
  // What the app shows when it starts: 'tray' (nothing; it waits in the tray), 'notify'
  // (a short "running in the tray" notification) or 'settings' (the Settings window).
  startMode: 'tray',
  updatePolicy: 'notify', // auto | notify | manual | off
  updateEvery: 6,         // hours between update checks: 1, 3, 6, 12, 24 or 168 (a week)
  lastUpdateCheck: 0,     // when the last check ran (ms), so a long period survives restarts

  // Timers from Home Assistant: voice satellites' timer lists and timer helpers.
  timers: {
    enabled: true,
    sources: [],           // entity ids to follow; empty = every timer list and timer helper
    show: 'countdown',     // countdown (from start until dismissed) | finished (only when done)
    theme: 'glass',        // flip | glass | led | nixie | ring | dial
    digitColor: '',        // colour for the numbers, e.g. '#ff8800'; '' = the design's own
    size: 'medium',        // small | medium | large
    sound: 'beeps',        // a sound id, or 'none'
    volume: 80,
    repeat: true,          // repeat the sound until dismissed (up to 2 minutes)
    clearInHa: true,       // Dismiss also removes a finished voice timer from Home Assistant
    notify: false,         // also show a desktop notification when a timer finishes
    animation: 'pulse',    // none | pulse | fireworks | wave | ripples | shake | rainbow
    animateWhen: 'always', // always | muted (only when no sound plays)
    placement: { displayId: null, x: -1, y: -1 }, // -1/-1 = top-right corner
  },

  // Alerts: desktop (and phone) notifications when something changes.
  // [{ id, name, entity_id, when: 'to'|'up'|'any', to, title, message, phone: [notify service], always, enabled }]
  alerts: [],
  // Messages Home Assistant automations send with the ha_overlay_notify event.
  haMessages: true,
  // Do not disturb: hold back popups, chimes and desktop alerts at these times (they go into History).
  // follow: Do-not-disturb entities (a phone's from the Home Assistant app, a speaker's switch) –
  // when any is on, it's quiet here too.
  dnd: { enabled: false, from: '22:00', to: '07:00', days: [0, 1, 2, 3, 4, 5, 6], follow: [], until: 0, holdRings: true, holdAlerts: true, holdPhone: false },
  // History of rings, alerts and messages.
  historyKeep: true,

  // Dashboard popup: one view of a Home Assistant dashboard in a small window.
  dashboard: {
    url_path: '',          // '' = the default dashboard (Overview)
    view: '',              // a view's path, or '' for the first
    kiosk: true,           // hide Home Assistant's sidebar and header
    onTop: true,           // keep it above other windows
    closeOnBlur: false,
    bounds: null,          // { displayId, x, y, width, height } where it was left
  },

  // Media player panel: what's playing on Home Assistant media players, with its controls.
  media: {
    players: [],          // media_player entity ids to offer, in order
    last: '',             // the one shown last time
    accent: '',           // '' = the app's accent, 'art' = taken from the album art, or '#rrggbb'
    hotkey: '',           // its own shortcut, e.g. 'CommandOrControl+Alt+M'
    closeOnBlur: true,    // hide when you click somewhere else
    toast: false,         // a desktop notification when the track changes
    coverLookup: 'missing', // look up cover art online: 'missing' (when the player has none), 'always' or 'off'
    // Background: 'blur' = blurred album art, 'art' = the cover art, 'picture' = your own picture
    // (copied into the app's folder). Zoom and opacity apply to 'art' and 'picture'.
    wallpaper: { source: 'blur', file: '', zoom: 100, opacity: 60 },
    placement: { displayId: null, x: -1, y: -1 }, // -1/-1 = bottom-right corner
  },
};

function file() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function merge(base, extra) {
  const out = { ...base, ...extra };
  out.placement = { ...base.placement, ...(extra.placement || {}) };
  // Settings from before one shortcut per view: one shortcut and what it showed.
  if (!extra.hotkeys && ('hotkey' in extra || 'hotkeyContent' in extra)) {
    const kind = ['camera', 'both', 'controls'].includes(extra.hotkeyContent) ? extra.hotkeyContent : 'both';
    out.hotkeys = { camera: '', both: '', controls: '' };
    out.hotkeys[kind] = typeof extra.hotkey === 'string' ? extra.hotkey : base.hotkeys.both;
    if (!extra.trayClick || extra.trayClick === 'hotkey') out.trayClick = kind;
  }
  out.hotkeys = { ...base.hotkeys, ...(out.hotkeys || {}) };
  if (out.trayClick === 'hotkey') out.trayClick = 'both';
  delete out.hotkey;
  delete out.hotkeyContent;
  if (!Array.isArray(out.controls)) out.controls = [];
  // Settings from before multiple cameras: one camera + trigger at the top level.
  if (!Array.isArray(extra.cameras) && (extra.cameraEntity || extra.chimeEntity)) {
    out.cameras = [{
      camera: extra.cameraEntity || '',
      trigger: extra.chimeEntity || '',
      title: extra.title || 'Front Door',
      aspect: Array.isArray(extra.aspect) ? extra.aspect : [3, 4],
    }];
  }
  if (!Array.isArray(out.cameras) || !out.cameras.length) out.cameras = JSON.parse(JSON.stringify(base.cameras));
  out.cameras = out.cameras.slice(0, 4).map((c) => ({
    camera: c.camera || '',
    trigger: c.trigger || '',
    title: c.title || 'Camera',
    aspect: Array.isArray(c.aspect) && c.aspect.length === 2 && c.aspect[0] > 0 ? c.aspect : [3, 4],
    chime: c.chime || 'default',
    live: c.live === 'pictures' ? 'pictures' : 'auto',
    still: c.still || '', // picture for History (a camera.* or image.* that gives real stills)
  }));
  for (const k of ['cameraEntity', 'chimeEntity', 'title', 'aspect']) delete out[k];
  out.timers = { ...base.timers, ...(extra.timers || {}) };
  out.timers.placement = { ...base.timers.placement, ...((extra.timers || {}).placement || {}) };
  if (!Array.isArray(out.timers.sources)) out.timers.sources = [];
  out.controlsPlacement = { ...base.controlsPlacement, ...(extra.controlsPlacement || {}) };
  out.dnd = { ...base.dnd, ...(extra.dnd || {}) };
  if (!Array.isArray(out.alerts)) out.alerts = [];
  out.dashboard = { ...base.dashboard, ...(extra.dashboard || {}) };
  out.media = { ...base.media, ...(extra.media || {}) };
  out.media.placement = { ...base.media.placement, ...((extra.media || {}).placement || {}) };
  out.media.wallpaper = { ...base.media.wallpaper, ...((extra.media || {}).wallpaper || {}) };
  if (!Array.isArray(out.media.players)) out.media.players = [];
  return out;
}

/** Settings from the old Windows-only app (non-secret parts only; its token is tied to that app). */
function importLegacy() {
  if (process.platform !== 'win32' || !process.env.APPDATA) return null;
  const legacy = path.join(process.env.APPDATA, 'DoorbellOverlay', 'settings.json');
  try {
    const o = JSON.parse(fs.readFileSync(legacy, 'utf8'));
    return {
      haUrl: o.HaUrl || DEFAULTS.haUrl,
      chimeEntity: o.ChimeEntity || '',
      cameraEntity: o.CameraEntity || '',
      title: o.Title || DEFAULTS.title,
      showSeconds: o.ShowSeconds || DEFAULTS.showSeconds,
      playChime: o.PlaySound !== false,
      streamAudio: !!o.StreamAudio,
      lockAspect: o.LockAspect !== false,
      aspect: [o.AspectW || 3, o.AspectH || 4],
      placement: { ...DEFAULTS.placement, width: o.Width || 360, height: o.Height || 480 },
      _importedLegacy: true,
    };
  } catch {
    return null;
  }
}

function load() {
  try {
    return merge(DEFAULTS, JSON.parse(fs.readFileSync(file(), 'utf8')));
  } catch {
    const legacy = importLegacy();
    return merge(DEFAULTS, legacy || {});
  }
}

function save(s) {
  const copy = { ...s };
  delete copy._importedLegacy;
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(copy, null, 2));
}

function getToken(s) {
  if (s.tokenEnc && safeStorage.isEncryptionAvailable()) {
    try {
      return safeStorage.decryptString(Buffer.from(s.tokenEnc, 'base64'));
    } catch {
      return '';
    }
  }
  return s.tokenPlain || '';
}

function setToken(s, token) {
  if (!token) {
    s.tokenEnc = '';
    s.tokenPlain = '';
  } else if (safeStorage.isEncryptionAvailable()) {
    s.tokenEnc = safeStorage.encryptString(token).toString('base64');
    s.tokenPlain = '';
  } else {
    // No system keyring available (some Linux desktops): fall back to the settings file.
    s.tokenEnc = '';
    s.tokenPlain = token;
  }
}

/** Settings safe to send to a renderer (no token). */
function publicCopy(s) {
  const c = JSON.parse(JSON.stringify(s));
  delete c.tokenEnc;
  delete c.tokenPlain;
  c.hasToken = !!getToken(s);
  return c;
}

module.exports = { DEFAULTS, load, save, getToken, setToken, publicCopy, merge };
