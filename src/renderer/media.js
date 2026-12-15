'use strict';
/* global api, UI_ICONS, svgIcon */

// Media player panel: what a Home Assistant media player is playing, with its controls.
// Main sends the players' state; the progress bar ticks here between updates.

const $ = (id) => document.getElementById(id);
const card = $('card');

let view = { players: [], selected: '', accent: '', connected: true };
let artData = new Map();   // picture url -> data URL ('' = couldn't load)
let artAccent = new Map(); // data URL -> colour picked from it
let seeking = false;
let volDragging = false;
let volSentAt = 0;

const icon = (name) => svgIcon(UI_ICONS[name]);
$('prev').innerHTML = icon('prev');
$('next').innerHTML = icon('next');
$('shuffle').innerHTML = icon('shuffle');
$('close').innerHTML = icon('close');
$('power').innerHTML = icon('power');
$('lib').innerHTML = icon('library');
$('artPh').innerHTML = icon('media');
$('shuffle').classList.add('toggle');
$('repeat').classList.add('toggle');

api.on('media:render', (d) => { view = d; render(); checkLibrary(); });
api.on('media:art', ({ url, data }) => { artData.set(url, data); render(); });

const current = () => view.players.find((p) => p.entity_id === view.selected) || view.players[0];
const act = (action, value) => {
  const p = current();
  if (p) api.send('media:action', { entity_id: p.entity_id, action, value });
};

// ---------------------------------------------------------------------------- drawing

function fmt(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const p = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${p(m)}:${p(s)}` : `${m}:${p(s)}`;
}

function livePosition(p) {
  if (!p.duration) return 0;
  let pos = p.position;
  if (p.state === 'playing' && p.positionAt) pos += (Date.now() - p.positionAt) / 1000;
  return Math.min(p.duration, Math.max(0, pos));
}

function setRange(el, frac) {
  el.style.setProperty('--p', (Math.max(0, Math.min(1, frac)) * 100).toFixed(2) + '%');
}

function render() {
  const p = current();

  // Player picker: a menu when there's more than one, else just its name.
  const many = view.players.length > 1;
  $('picker').classList.toggle('hidden', !many);
  $('single').classList.toggle('hidden', many);
  if (many) {
    const opts = view.players.map((x) => `${x.entity_id}|${x.name}|${x.state}`).join(',');
    if ($('picker').dataset.sig !== opts) {
      $('picker').dataset.sig = opts;
      $('picker').innerHTML = view.players.map((x) =>
        `<option value="${x.entity_id}">${escapeHtml(x.name)}${x.state === 'playing' ? '  ♪' : ''}</option>`).join('');
    }
    $('picker').value = p ? p.entity_id : '';
  }
  $('single').textContent = p ? p.name : '';
  if (!p) return;

  const off = ['off', 'standby', 'unavailable', 'unknown'].includes(p.state);
  const idle = off || p.state === 'idle' || (!p.title && p.state !== 'playing' && p.state !== 'paused');
  card.classList.toggle('idle', idle);
  $('stateDot').classList.toggle('playing', p.state === 'playing');
  $('stateDot').title = p.state;

  // Words
  $('title').textContent = p.title || (off ? (p.state === 'unavailable' ? 'Not available' : 'Off') : 'Nothing playing');
  $('artist').textContent = p.artist || (p.title ? '' : p.source);
  $('album').textContent = [p.album, p.title ? p.source : ''].filter(Boolean).join(' · ');

  // Album art (and the colour it gives, when the accent follows the art)
  const art = p.picture ? artData.get(p.picture) : '';
  $('art').classList.toggle('has', !!art);
  if (art && $('artImg').src !== art) $('artImg').src = art;
  $('bg').style.backgroundImage = art ? `url("${art}")` : 'none';
  drawWallpaper(view.wallpaper, art);
  applyAccent(art);

  // Buttons
  const playing = p.state === 'playing';
  $('playPause').innerHTML = icon(playing ? 'pause' : 'play');
  $('playPause').title = playing ? 'Pause' : 'Play';
  $('playPause').disabled = !p.can.playPause || off;
  $('prev').disabled = !p.can.prev || off;
  $('next').disabled = !p.can.next || off;
  $('shuffle').classList.toggle('hide', !p.can.shuffle);
  $('shuffle').classList.toggle('on', p.shuffle);
  $('shuffle').title = p.shuffle ? 'Shuffle is on' : 'Shuffle is off';
  $('repeat').classList.toggle('hide', !p.can.repeat);
  $('repeat').classList.toggle('on', p.repeat !== 'off');
  $('repeat').innerHTML = icon(p.repeat === 'one' ? 'repeatOne' : 'repeat');
  $('repeat').title = { off: 'Repeat is off', all: 'Repeating all', one: 'Repeating this track' }[p.repeat];
  $('power').classList.toggle('hidden', !(p.can.on || p.can.off));
  $('power').classList.toggle('on', !off);
  $('power').title = off ? 'Turn on' : 'Turn off';

  // Progress
  $('progressRow').classList.toggle('hidden', !p.duration);
  $('seek').disabled = !p.can.seek;
  tick();

  // Volume
  const showVol = p.can.volume || p.can.mute;
  $('volumeRow').classList.toggle('hidden', !showVol || p.state === 'unavailable');
  $('vol').disabled = !p.can.volume;
  $('vol').classList.toggle('hidden', !p.can.volume);
  $('volVal').classList.toggle('hidden', !p.can.volume);
  $('mute').classList.toggle('hidden', !p.can.mute);
  $('mute').innerHTML = icon(p.muted ? 'volOff' : 'volOn');
  $('mute').title = p.muted ? 'Unmute' : 'Mute';
  // Don't jump the slider back while it's being moved, or just after (the player takes a moment).
  if (!volDragging && Date.now() - volSentAt > 1500 && p.volume != null) {
    $('vol').value = Math.round(p.volume * 100);
  }
  setRange($('vol'), $('vol').value / 100);
  $('volVal').textContent = p.muted ? 'Muted' : `${$('vol').value}%`;

  const msg = !view.connected ? 'Not connected to Home Assistant' : '';
  $('msg').textContent = msg;
  $('msg').classList.toggle('hidden', !msg);
  reportSize();
}

function drawWallpaper(w, art) {
  const data = w ? (w.source === 'art' ? art : w.data) : '';
  card.classList.toggle('has-wall', !!data);
  const el = $('wall');
  if (!data) { el.style.backgroundImage = 'none'; el.dataset.src = ''; return; }
  const sig = String(data.length) + data.slice(-32);
  if (el.dataset.src !== sig) {
    el.dataset.src = sig;
    el.style.backgroundImage = `url("${data}")`;
  }
  el.style.transform = `scale(${(w.zoom || 100) / 100})`;
  el.style.opacity = String((w.opacity ?? 60) / 100);
}

function tick() {
  const p = current();
  if (!p || !p.duration || seeking) return;
  const pos = livePosition(p);
  $('pos').textContent = fmt(pos);
  $('dur').textContent = fmt(p.duration);
  $('seek').value = Math.round((pos / p.duration) * 1000);
  setRange($('seek'), pos / p.duration);
}
setInterval(tick, 500);

function escapeHtml(t) {
  return String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------------------------------------------------------------------------- accent colour

function applyAccent(art) {
  let c = view.accent || '';
  if (c === 'art') c = (art && artAccent.get(art)) || document.documentElement.style.getPropertyValue('--accent') || '#4fc3f7';
  if (view.accent === 'art' && art && !artAccent.has(art)) pickFromArt(art);
  card.style.setProperty('--m', c);
}

/** A lively colour from the album art: the most common strongly coloured hue, brightened to read on dark. */
function pickFromArt(data) {
  artAccent.set(data, '');
  const img = new Image();
  img.onload = () => {
    const n = 32;
    const cv = document.createElement('canvas');
    cv.width = cv.height = n;
    const g = cv.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, n, n);
    const px = g.getImageData(0, 0, n, n).data;
    const bins = new Map();
    for (let i = 0; i < px.length; i += 4) {
      const [h, s, l] = rgbToHsl(px[i], px[i + 1], px[i + 2]);
      if (s < 0.25 || l < 0.15 || l > 0.9) continue;
      const k = Math.round(h * 24) % 24;
      const b = bins.get(k) || { w: 0, h: 0, s: 0 };
      const w = s * (1 - Math.abs(l - 0.5));
      b.w += w; b.h += h * w; b.s += s * w;
      bins.set(k, b);
    }
    let best = null;
    for (const b of bins.values()) if (!best || b.w > best.w) best = b;
    const colour = best ? hslToHex(best.h / best.w, Math.min(0.85, Math.max(0.55, best.s / best.w)), 0.62) : '';
    artAccent.set(data, colour);
    render();
  };
  img.src = data;
}

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}

function hslToHex(h, s, l) {
  const f = (n) => {
    const k = (n + h * 12) % 12;
    const a = s * Math.min(l, 1 - l);
    const c = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(c * 255).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

// ---------------------------------------------------------------------------- controls

$('playPause').onclick = () => act('playPause');
$('prev').onclick = () => act('prev');
$('next').onclick = () => act('next');
$('shuffle').onclick = () => act('shuffle');
$('repeat').onclick = () => act('repeat');
$('mute').onclick = () => act('mute');
$('power').onclick = () => act('power');
$('close').onclick = () => api.send('media:close');
$('picker').onchange = (e) => api.send('media:select', e.target.value);

$('seek').addEventListener('input', () => {
  const p = current();
  if (!p) return;
  seeking = true;
  const pos = ($('seek').value / 1000) * p.duration;
  $('pos').textContent = fmt(pos);
  setRange($('seek'), $('seek').value / 1000);
});
$('seek').addEventListener('change', () => {
  const p = current();
  seeking = false;
  if (!p) return;
  const pos = ($('seek').value / 1000) * p.duration;
  // Show the new spot straight away; the player's own update follows.
  p.position = pos;
  p.positionAt = Date.now();
  act('seek', pos);
});

let volTimer = null;
$('vol').addEventListener('input', () => {
  volDragging = true;
  setRange($('vol'), $('vol').value / 100);
  $('volVal').textContent = `${$('vol').value}%`;
  clearTimeout(volTimer);
  volTimer = setTimeout(() => { volSentAt = Date.now(); act('volume', $('vol').value / 100); }, 120);
});
$('vol').addEventListener('change', () => {
  volDragging = false;
  clearTimeout(volTimer);
  volSentAt = Date.now();
  act('volume', $('vol').value / 100);
});
// Scroll anywhere on the panel to change the volume.
card.addEventListener('wheel', (e) => {
  const p = current();
  if (!p || !p.can.volume || e.target.closest('select, .lib')) return;
  e.preventDefault();
  const v = Math.max(0, Math.min(100, Number($('vol').value) + (e.deltaY < 0 ? 5 : -5)));
  $('vol').value = v;
  setRange($('vol'), v / 100);
  $('volVal').textContent = `${v}%`;
  clearTimeout(volTimer);
  volTimer = setTimeout(() => { volSentAt = Date.now(); act('volume', v / 100); }, 150);
}, { passive: false });

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') api.send('media:close');
  else if (e.key === ' ' && !e.target.closest('input,select')) { e.preventDefault(); act('playPause'); }
});

// ---------------------------------------------------------------------------- dragging

let drag = null;
card.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || e.target.closest('button,input,select,.lib-list')) return;
  drag = { x: e.screenX, y: e.screenY, moved: false, id: e.pointerId };
  card.setPointerCapture(e.pointerId);
  api.send('media:dragStart');
});
card.addEventListener('pointermove', (e) => {
  if (!drag) return;
  if (!drag.moved && Math.hypot(e.screenX - drag.x, e.screenY - drag.y) < 4) return;
  drag.moved = true;
  card.classList.add('dragging');
  api.send('media:drag');
});
const endDrag = () => {
  if (!drag) return;
  api.send('media:dragEnd', { moved: drag.moved });
  card.classList.remove('dragging');
  drag = null;
};
card.addEventListener('pointerup', endDrag);
card.addEventListener('pointercancel', endDrag);

// ---------------------------------------------------------------------------- size

let lastSize = '';
function reportSize() {
  const r = card.getBoundingClientRect();
  const key = `${Math.ceil(r.width)}x${Math.ceil(r.height)}`;
  if (key === lastSize) return;
  lastSize = key;
  api.send('media:size', { w: Math.ceil(r.width), h: Math.ceil(r.height) });
}
new ResizeObserver(reportSize).observe(card);


// ---------------------------------------------------------------------------- Music Assistant library

// Playlists, albums, radio and favourites of a Music Assistant player; tap one to play it.
const LIB_KINDS = [['favorites', 'Favourites'], ['playlist', 'Playlists'], ['album', 'Albums'], ['radio', 'Radio']];
let libOpen = false;
let libKind = 'favorites';
let libFor = '';
let libReq = 0;
const libPics = new Map();

async function checkLibrary() {
  const p = current();
  const id = p ? p.entity_id : '';
  if (id === libFor) return;
  libFor = id;
  let ok = false;
  try { ok = id ? await api.invoke('media:libraryAvailable', id) : false; } catch {}
  if (libFor !== id) return;
  $('lib').classList.toggle('hidden', !ok);
  if (!ok && libOpen) toggleLibrary(false);
}

function toggleLibrary(open = !libOpen) {
  libOpen = open;
  $('libView').classList.toggle('hidden', !open);
  $('lib').classList.toggle('on', open);
  card.classList.toggle('lib-open', open);
  if (open) { renderLibTabs(); loadLibrary(); }
  reportSize();
}

function renderLibTabs() {
  $('libTabs').innerHTML = '';
  for (const [k, label] of LIB_KINDS) {
    const b = document.createElement('button');
    b.className = 'lib-tab' + (k === libKind ? ' on' : '');
    b.textContent = label;
    b.onclick = () => { libKind = k; renderLibTabs(); loadLibrary(); };
    $('libTabs').appendChild(b);
  }
}

async function loadLibrary() {
  const req = ++libReq;
  const list = $('libList');
  list.innerHTML = '<div class="lib-empty">Loading…</div>';
  let items = [];
  try {
    items = await api.invoke('media:library', { kind: libKind, search: $('libSearch').value.trim() });
  } catch (e) {
    if (req === libReq) list.innerHTML = `<div class="lib-empty">${escapeHtml(String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))}</div>`;
    return;
  }
  if (req !== libReq) return;
  list.innerHTML = items.length ? '' : '<div class="lib-empty">Nothing here yet.</div>';
  for (const it of items) {
    const row = document.createElement('button');
    row.className = 'lib-item';
    row.innerHTML = `<span class="lib-art">${icon('media')}</span><span class="lib-txt"><span class="lib-name">${escapeHtml(it.name)}</span><span class="lib-sub">${escapeHtml(it.sub)}</span></span>`;
    row.title = 'Play ' + it.name;
    row.onclick = async () => {
      const p = current();
      if (!p) return;
      row.classList.add('busy');
      try { await api.invoke('media:playItem', { entity_id: p.entity_id, uri: it.uri, media_type: it.media_type }); toggleLibrary(false); } catch {}
      row.classList.remove('busy');
    };
    if (it.image) {
      const art = row.querySelector('.lib-art');
      const set = (d) => { if (d) { art.style.backgroundImage = `url("${d}")`; art.innerHTML = ''; } };
      if (libPics.has(it.image)) set(libPics.get(it.image));
      else api.invoke('media:libraryImage', it.image).then((d) => { libPics.set(it.image, d); set(d); });
    }
    list.appendChild(row);
  }
  reportSize();
}

$('lib').onclick = () => toggleLibrary();
let libSearchTimer = null;
$('libSearch').addEventListener('input', () => { clearTimeout(libSearchTimer); libSearchTimer = setTimeout(loadLibrary, 350); });
