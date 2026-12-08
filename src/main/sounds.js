'use strict';
const { app, dialog } = require('electron');
const fs = require('fs');
const path = require('path');

const ASSETS = path.join(__dirname, '..', '..', 'assets');

const BUILT_IN = [
  { id: 'dingdong', name: 'Ding-dong', file: path.join(ASSETS, 'chime.wav') },
  { id: 'bell', name: 'Bell', file: path.join(ASSETS, 'bell.wav') },
  { id: 'soft', name: 'Soft rising chime', file: path.join(ASSETS, 'soft.wav') },
  { id: 'beeps', name: 'Kitchen timer beeps', file: path.join(ASSETS, 'beeps.wav') },
  { id: 'alarm', name: 'Digital alarm', file: path.join(ASSETS, 'alarm.wav') },
];

const TYPES = { '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav' };
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_CUSTOM = 12;

function soundsDir() {
  return path.join(app.getPath('userData'), 'sounds');
}

/** All sounds a user can pick: built-in ones, then their own. */
function list(settings) {
  return [
    ...BUILT_IN.map((b) => ({ id: b.id, name: b.name, builtIn: true })),
    ...(settings.customSounds || []).map((c) => ({ id: c.id, name: c.name, builtIn: false })),
  ];
}

function fileFor(settings, id) {
  const b = BUILT_IN.find((x) => x.id === id);
  if (b) return b.file;
  const c = (settings.customSounds || []).find((x) => x.id === id);
  if (!c) return null;
  // Only ever files inside our own sounds folder.
  const f = path.join(soundsDir(), path.basename(c.file));
  return fs.existsSync(f) ? f : null;
}

/** The sound as a data: URL, ready for an <audio> element. */
function dataUrl(settings, id) {
  const f = fileFor(settings, id) || BUILT_IN[0].file;
  const type = TYPES[path.extname(f).toLowerCase()] || 'audio/wav';
  return `data:${type};base64,${fs.readFileSync(f).toString('base64')}`;
}

/** Ask for an mp3/ogg/wav file and copy it into the app's sounds folder. */
async function add(parentWin, settings) {
  if ((settings.customSounds || []).length >= MAX_CUSTOM) {
    throw new Error(`You can add up to ${MAX_CUSTOM} sounds – remove one first.`);
  }
  const r = await dialog.showOpenDialog(parentWin, {
    title: 'Choose a chime sound',
    filters: [{ name: 'Sounds', extensions: ['mp3', 'ogg', 'wav'] }],
    properties: ['openFile'],
  });
  if (r.canceled || !r.filePaths.length) return null;
  const src = r.filePaths[0];
  const ext = path.extname(src).toLowerCase();
  if (!TYPES[ext]) throw new Error('Choose an mp3, ogg or wav file.');
  const size = fs.statSync(src).size;
  if (size > MAX_BYTES) throw new Error('That file is over 5 MB – a chime should be a short clip.');
  fs.mkdirSync(soundsDir(), { recursive: true });
  const id = 'custom-' + Date.now().toString(36);
  const file = id + ext;
  fs.copyFileSync(src, path.join(soundsDir(), file));
  return { id, name: path.basename(src, ext).slice(0, 40), file };
}

/** Delete copied files no longer used by the saved settings. */
function tidy(settings) {
  const keep = new Set((settings.customSounds || []).map((c) => path.basename(c.file)));
  try {
    for (const f of fs.readdirSync(soundsDir())) {
      if (!keep.has(f)) fs.unlinkSync(path.join(soundsDir(), f));
    }
  } catch { /* no folder yet */ }
}

/** Which sound a ring on this camera plays, or null for none. */
function forCamera(settings, cam) {
  if (!settings.playChime) return null;
  const choice = (cam && cam.chime) || 'default';
  if (choice === 'none') return null;
  const id = choice === 'default' ? settings.chimeSound : choice;
  return fileFor(settings, id) ? id : BUILT_IN[0].id;
}

/** Which sound a finished timer plays, or null when timers are silent. */
function forTimer(settings) {
  const t = settings.timers || {};
  if (!t.sound || t.sound === 'none') return null;
  return fileFor(settings, t.sound) ? t.sound : 'beeps';
}

module.exports = { BUILT_IN, list, dataUrl, add, tidy, forCamera, forTimer };
