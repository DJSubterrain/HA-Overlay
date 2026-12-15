'use strict';
const { app } = require('electron');
const fs = require('fs');
const path = require('path');

/*
 * History of doorbell rings, alerts and messages from Home Assistant, newest first.
 * Kept in the app's folder (history/history.json) with a small picture per entry when there is one.
 */

const MAX = 300;
const dir = () => path.join(app.getPath('userData'), 'history');
const listFile = () => path.join(dir(), 'history.json');
const ID = /^[a-z0-9]{6,32}$/;

let entries = null;
let saveTimer = null;
const listeners = new Set();

function load() {
  if (entries) return entries;
  try {
    const data = JSON.parse(fs.readFileSync(listFile(), 'utf8'));
    entries = Array.isArray(data) ? data.filter((e) => e && ID.test(e.id)) : [];
  } catch {
    entries = [];
  }
  return entries;
}

function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(dir(), { recursive: true });
      fs.writeFileSync(listFile(), JSON.stringify(entries));
    } catch { /* disk full or read-only: history just isn't kept */ }
  }, 300);
  for (const fn of listeners) { try { fn(); } catch {} }
}

function imagePath(id) {
  return path.join(dir(), id + '.jpg');
}

/**
 * Add an entry. kind: 'ring' | 'alert' | 'message'. image: a data: URL (optional).
 * missed: it happened while the popup was held back (Do not disturb).
 */
function add({ kind, title, message = '', image = null, missed = false, source = '' }) {
  load();
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const e = {
    id, ts: Date.now(), kind,
    title: String(title || '').slice(0, 120),
    message: String(message || '').slice(0, 500),
    source: String(source || '').slice(0, 80),
    missed: !!missed,
    seen: !missed,
    image: false,
  };
  entries.unshift(e);
  for (const old of entries.splice(MAX)) removeImage(old);
  if (image) setImage(id, image);
  save();
  return e;
}

/** Attach a picture later (a snapshot can take a few seconds). */
function setImage(id, dataUrl) {
  const e = load().find((x) => x.id === id);
  const m = /^data:image\/[a-z+]+;base64,(.+)$/i.exec(String(dataUrl || ''));
  if (!e || !m) return;
  try {
    fs.mkdirSync(dir(), { recursive: true });
    fs.writeFileSync(imagePath(id), Buffer.from(m[1], 'base64'));
    e.image = true;
    save();
  } catch {}
}

function removeImage(e) {
  if (e && e.image) { try { fs.unlinkSync(imagePath(e.id)); } catch {} }
}

function image(id) {
  if (!ID.test(String(id))) return '';
  try {
    return 'data:image/jpeg;base64,' + fs.readFileSync(imagePath(id)).toString('base64');
  } catch {
    return '';
  }
}

function list() {
  return load().slice();
}

function remove(id) {
  load();
  const i = entries.findIndex((e) => e.id === id);
  if (i < 0) return;
  removeImage(entries[i]);
  entries.splice(i, 1);
  save();
}

function clear() {
  load();
  for (const e of entries) removeImage(e);
  entries = [];
  save();
}

function markSeen() {
  let changed = false;
  for (const e of load()) if (!e.seen) { e.seen = true; changed = true; }
  if (changed) save();
}

function missedRings() {
  return load().filter((e) => e.kind === 'ring' && e.missed && !e.seen);
}

function onChange(fn) {
  listeners.add(fn);
}

module.exports = { add, setImage, image, list, remove, clear, markSeen, missedRings, onChange };
