'use strict';
const { app, dialog } = require('electron');
const fs = require('fs');
const path = require('path');

// Background pictures for the media player, copied into the app's own folder so they
// keep working if the original is moved or deleted.

const TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
const MAX_BYTES = 15 * 1024 * 1024;
const NAME = /^media-[a-z0-9]+\.(png|jpe?g|webp|gif)$/;

const dir = () => path.join(app.getPath('userData'), 'wallpapers');

function valid(file) {
  return typeof file === 'string' && NAME.test(file);
}

/** Ask for a picture and copy it in; returns its new file name, or null if cancelled. */
async function add(parentWin) {
  const r = await dialog.showOpenDialog(parentWin, {
    title: 'Choose a background picture',
    filters: [{ name: 'Pictures', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }],
    properties: ['openFile'],
  });
  if (r.canceled || !r.filePaths.length) return null;
  const src = r.filePaths[0];
  const ext = path.extname(src).toLowerCase();
  if (!TYPES[ext]) throw new Error('Choose a png, jpg, webp or gif picture.');
  if (fs.statSync(src).size > MAX_BYTES) throw new Error('That picture is over 15 MB – try a smaller one.');
  fs.mkdirSync(dir(), { recursive: true });
  const file = 'media-' + Date.now().toString(36) + (ext === '.jpeg' ? '.jpg' : ext);
  fs.copyFileSync(src, path.join(dir(), file));
  return file;
}

/** The picture as a data: URL, or '' if it's missing. */
function dataUrl(file) {
  if (!valid(file)) return '';
  try {
    const buf = fs.readFileSync(path.join(dir(), file));
    return `data:${TYPES[path.extname(file)]};base64,${buf.toString('base64')}`;
  } catch {
    return '';
  }
}

/** Delete copied pictures the saved settings no longer use. */
function tidy(settings) {
  const keep = (settings.media && settings.media.wallpaper && settings.media.wallpaper.file) || '';
  try {
    for (const f of fs.readdirSync(dir())) if (f !== keep) fs.unlinkSync(path.join(dir(), f));
  } catch { /* no folder yet */ }
}

module.exports = { add, dataUrl, tidy, valid };
