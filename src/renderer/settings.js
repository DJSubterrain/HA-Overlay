'use strict';
/* global api, UI_ICONS, svgIcon */

const $ = (id) => document.getElementById(id);
const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let S = null;          // working copy of settings
let info = null;       // platform, displays, etc.
let entities = [];     // from Home Assistant
let entityMap = new Map();
let filter = 'all';
let builtInSounds = [];
let dirty = false;

const ACCENTS = ['#4fc3f7', '#7c8cff', '#b388ff', '#ff6fae', '#ff8a65', '#ffc857', '#4cd18a', '#26c6da'];
const CHIP_DOMAINS = {
  all: null,
  lights: ['light'],
  switches: ['switch', 'input_boolean', 'fan', 'siren', 'humidifier', 'automation'],
  scenes: ['scene', 'script', 'button', 'input_button'],
  locks: ['lock', 'cover'],
  media: ['media_player'],
  sensors: ['sensor', 'binary_sensor', 'climate', 'weather'],
};
const CHIP_LABELS = { all: 'All', lights: 'Lights', switches: 'Switches', scenes: 'Scenes & scripts', locks: 'Locks & covers', media: 'Media', sensors: 'Sensors' };

// --------------------------------------------------------------------------- init

(async function init() {
  document.querySelectorAll('nav a').forEach((a) => {
    a.insertAdjacentHTML('afterbegin', svgIcon(UI_ICONS[a.dataset.ic]));
  });
  $('searchIcon').innerHTML = svgIcon(UI_ICONS.search);

  info = await api.invoke('settings:get');
  S = info.settings;
  $('version').textContent = 'Version ' + info.version;
  $('aboutVer').textContent = info.version;
  setAccent(S.accent);
  setStatus(info.status);

  bindField('haUrl');
  builtInSounds = (await api.invoke('chime:list')).filter((x) => x.builtIn);
  if (!Array.isArray(S.customSounds)) S.customSounds = [];
  setupChime();
  renderCams();
  $('addCam').onclick = () => {
    if (S.cameras.length >= 4) return;
    S.cameras.push({ camera: '', trigger: '', title: 'Camera ' + (S.cameras.length + 1), aspect: [16, 9] });
    renderCams();
    markDirty();
  };
  bindField('showSeconds', (v) => parseInt(v, 10) || 60);
  ['playChime', 'streamAudio', 'showControlsOnRing', 'lockAspect'].forEach((k) => bindCheck(k));
  setupUpdates();
  $('openAtLogin').checked = !!info.openAtLogin;
  $('openAtLogin').addEventListener('change', markDirty);
  $('hotkeyContent').value = S.hotkeyContent || 'both';
  $('hotkeyContent').addEventListener('change', (e) => { S.hotkeyContent = e.target.value; markDirty(); });
  $('token').placeholder = S.hasToken ? 'Saved – leave blank to keep it' : 'Paste the token here';
  $('token').addEventListener('input', markDirty);

  $('waylandNote').classList.toggle('hidden', !info.wayland);
  $('waylandPlace').classList.toggle('hidden', !info.wayland);

  renderColumns();
  renderChips();
  renderControls();
  renderHotkey();
  renderDisplays();
  renderSwatches();
  renderFrames();
  renderShadows();

  $('testConn').onclick = () => loadEntities(true);
  $('tokenHelp').onclick = (e) => { e.preventDefault(); api.send('app:openExternal', ($('haUrl').value || S.haUrl).replace(/\/+$/, '') + '/profile/security'); };
  document.querySelectorAll('[data-url]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); api.send('app:openExternal', a.dataset.url); }));
  $('search').addEventListener('input', renderResults);
  $('save').onclick = save;
  $('previewBtn').onclick = () => api.send('settings:test', S);
  $('setPos').onclick = setPosition;
  $('corner').onclick = () => { S.placement.x = -1; S.placement.y = -1; renderPlaceInfo(); markDirty(); };
  $('identify').onclick = () => api.send('settings:identify');

  api.on('settings:status', setStatus);
  api.on('settings:goto', (id) => goTo(id));
  setupScrollSpy();
  if (location.hash) goTo(location.hash.slice(1));

  if (S.hasToken) loadEntities(false);
  else renderResults();

  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(); }
  });
})();

function bindField(key, conv = (v) => v) {
  const el = $(key);
  el.value = S[key] ?? '';
  el.addEventListener('input', () => { S[key] = conv(el.value); markDirty(); });
}
function bindCheck(key) {
  const el = $(key);
  el.checked = !!S[key];
  el.addEventListener('change', () => { S[key] = el.checked; markDirty(); if (key === 'lockAspect') renderPlaceInfo(); });
}

function markDirty() {
  dirty = true;
  $('saveMsg').className = 'note';
  $('saveMsg').textContent = 'Unsaved changes';
}

function setAccent(c) {
  document.documentElement.style.setProperty('--accent', c);
}

function setStatus(text) {
  $('connText').textContent = text;
  const dot = $('connDot');
  dot.className = 'cdot' + (text === 'Connected' ? ' ok' : /rejected|reach|No access/.test(text) ? ' bad' : '');
}

function goTo(id) {
  const el = document.getElementById(id);
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function setupScrollSpy() {
  const links = [...document.querySelectorAll('nav a')];
  links.forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); goTo(a.getAttribute('href').slice(1)); }));
  const main = $('main');
  const update = () => {
    let current = links[0];
    for (const a of links) {
      const sec = document.querySelector(a.getAttribute('href'));
      if (sec && sec.offsetTop - main.scrollTop <= 120) current = a;
    }
    links.forEach((a) => a.classList.toggle('active', a === current));
  };
  main.addEventListener('scroll', update);
  update();
}

// --------------------------------------------------------------------------- Home Assistant entities

async function loadEntities(fromButton) {
  const out = $('connResult');
  out.className = 'note';
  out.textContent = 'Connecting…';
  try {
    entities = await api.invoke('settings:entities', { haUrl: $('haUrl').value.trim(), token: $('token').value.trim() });
    entityMap = new Map(entities.map((e) => [e.entity_id, e]));
    out.className = 'note ok';
    out.textContent = `Connected – ${entities.length} entities found.`;
    fillDatalist('eventList', entities.filter((e) => /^(event|binary_sensor)\./.test(e.entity_id)));
    fillDatalist('cameraList', entities.filter((e) => e.domain === 'camera'));
    renderControls();
    renderResults();
  } catch (e) {
    out.className = 'note bad';
    out.textContent = 'Couldn’t connect: ' + cleanErr(e);
    if (!fromButton) renderResults();
  }
}

function fillDatalist(id, list) {
  $(id).innerHTML = list.map((e) => `<option value="${esc(e.entity_id)}">${esc(e.name)}</option>`).join('');
}

function cleanErr(e) {
  return String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

// --------------------------------------------------------------------------- cameras

function renderCams() {
  const box = $('cams');
  box.innerHTML = '';
  S.cameras.forEach((c, i) => {
    const card = document.createElement('div');
    card.className = 'cam-card';
    card.innerHTML = `
      <div class="cam-head">
        <span class="badge">${svgIcon(UI_ICONS.cctv)}</span>
        <b>Camera ${i + 1}</b>
        <span class="spacer"></span>
        ${S.cameras.length > 1 ? `<button class="mini" data-a="up" title="Move up">${svgIcon(UI_ICONS.up)}</button>
        <button class="mini" data-a="down" title="Move down">${svgIcon(UI_ICONS.down)}</button>
        <button class="mini del" data-a="del" title="Remove">${svgIcon(UI_ICONS.del)}</button>` : ''}
      </div>
      <label class="row"><span class="lbl">Camera</span>
        <input data-k="camera" list="cameraList" spellcheck="false" placeholder="camera.front_door" value="${esc(c.camera)}"></label>
      <label class="row"><span class="lbl">Pops up when<small>Optional – a doorbell press (e.g. <code>event.front_door_chime</code>) or a sensor turning on</small></span>
        <input data-k="trigger" list="eventList" spellcheck="false" placeholder="event.front_door_chime" value="${esc(c.trigger)}"></label>
      <label class="row"><span class="lbl">Title</span>
        <input data-k="title" placeholder="Front Door" maxlength="40" value="${esc(c.title)}"></label>
      <div class="row"><span class="lbl">Chime<small>What plays when this camera pops up</small></span>
        <div class="inline"><select data-chime class="sound-sel">${camChimeOptions(c.chime || 'default')}</select>
        <button class="mini play" data-play title="Play">${svgIcon(UI_ICONS.play)}</button></div></div>`;
    card.querySelector('[data-chime]').addEventListener('change', (e) => { c.chime = e.target.value; markDirty(); });
    card.querySelector('[data-play]').addEventListener('click', () => {
      const v = c.chime || 'default';
      if (v !== 'none') previewSound(v === 'default' ? S.chimeSound : v);
    });
    card.querySelectorAll('input').forEach((inp) => inp.addEventListener('input', () => {
      c[inp.dataset.k] = inp.value.trim();
      markDirty();
    }));
    card.querySelectorAll('.mini').forEach((b) => b.addEventListener('click', () => {
      const a = b.dataset.a;
      if (a === 'del') S.cameras.splice(i, 1);
      if (a === 'up' && i > 0) [S.cameras[i - 1], S.cameras[i]] = [S.cameras[i], S.cameras[i - 1]];
      if (a === 'down' && i < S.cameras.length - 1) [S.cameras[i + 1], S.cameras[i]] = [S.cameras[i], S.cameras[i + 1]];
      renderCams();
      renderPlaceInfo();
      markDirty();
    }));
    box.appendChild(card);
  });
  $('addCam').classList.toggle('hidden', S.cameras.length >= 4);
}

// --------------------------------------------------------------------------- chime sounds

function allSounds() {
  return [...builtInSounds, ...S.customSounds.map((c) => ({ id: c.id, name: c.name, builtIn: false }))];
}

function soundName(id) {
  const x = allSounds().find((y) => y.id === id);
  return x ? x.name : 'Ding-dong';
}

function soundOptions(selected) {
  const b = builtInSounds.map((x) => `<option value="${x.id}"${x.id === selected ? ' selected' : ''}>${esc(x.name)}</option>`).join('');
  const c = S.customSounds.map((x) => `<option value="${x.id}"${x.id === selected ? ' selected' : ''}>${esc(x.name)}</option>`).join('');
  return `<optgroup label="Built-in">${b}</optgroup>` + (c ? `<optgroup label="Your sounds">${c}</optgroup>` : '');
}

function camChimeOptions(selected) {
  return `<option value="default"${selected === 'default' ? ' selected' : ''}>Default (${esc(soundName(S.chimeSound))})</option>` +
    `<option value="none"${selected === 'none' ? ' selected' : ''}>None – silent</option>` +
    soundOptions(selected);
}

function setupChime() {
  $('chimePlay').innerHTML = svgIcon(UI_ICONS.play);
  $('chimeDel').innerHTML = svgIcon(UI_ICONS.del);
  if (S.chimeVolume == null) S.chimeVolume = 80;
  $('chimeVolume').value = S.chimeVolume;
  $('volVal').textContent = S.chimeVolume + '%';
  $('chimeVolume').oninput = (e) => { S.chimeVolume = parseInt(e.target.value, 10); $('volVal').textContent = S.chimeVolume + '%'; markDirty(); };
  $('chimeVolume').onchange = () => previewSound(S.chimeSound);
  $('chimeSound').onchange = (e) => { S.chimeSound = e.target.value; renderChime(); renderCams(); markDirty(); previewSound(S.chimeSound); };
  $('chimePlay').onclick = () => previewSound(S.chimeSound);
  $('chimeAdd').onclick = addSound;
  $('chimeDel').onclick = removeSound;
  renderChime();
}

function renderChime() {
  $('chimeSound').innerHTML = soundOptions(S.chimeSound || 'dingdong');
  $('chimeDel').classList.toggle('hidden', !S.customSounds.some((c) => c.id === S.chimeSound));
}

function chimeMsg(text, cls = 'note') {
  $('chimeMsgRow').classList.toggle('hidden', !text);
  $('chimeMsg').className = cls;
  $('chimeMsg').textContent = text || '';
}

let previewAudio = null;
async function previewSound(id) {
  try {
    const url = await api.invoke('chime:data', { id, customSounds: S.customSounds });
    if (previewAudio) previewAudio.pause();
    previewAudio = new Audio(url);
    previewAudio.volume = (S.chimeVolume ?? 80) / 100;
    await previewAudio.play();
  } catch (e) {
    chimeMsg('Couldn’t play that sound: ' + cleanErr(e), 'note bad');
  }
}

async function addSound() {
  try {
    const snd = await api.invoke('chime:add', S.customSounds);
    if (!snd) return;
    S.customSounds.push(snd);
    S.chimeSound = snd.id;
    renderChime();
    renderCams();
    markDirty();
    chimeMsg(`Added “${snd.name}”. Press Save to keep it.`, 'note ok');
    previewSound(snd.id);
  } catch (e) {
    chimeMsg(cleanErr(e), 'note bad');
  }
}

function removeSound() {
  const id = S.chimeSound;
  S.customSounds = S.customSounds.filter((c) => c.id !== id);
  S.chimeSound = 'dingdong';
  S.cameras.forEach((c) => { if (c.chime === id) c.chime = 'default'; });
  renderChime();
  renderCams();
  markDirty();
  chimeMsg('Sound removed. Press Save to finish.', 'note');
}

// --------------------------------------------------------------------------- controls editor

function renderColumns() {
  const box = $('cols');
  box.innerHTML = '';
  for (let n = 1; n <= 6; n++) {
    const b = document.createElement('button');
    b.textContent = n;
    b.className = S.controlsColumns === n ? 'on' : '';
    b.onclick = () => { S.controlsColumns = n; renderColumns(); renderPreview(); markDirty(); };
    box.appendChild(b);
  }
}

function renderChips() {
  $('chips').innerHTML = '';
  for (const k of Object.keys(CHIP_DOMAINS)) {
    const b = document.createElement('button');
    b.className = 'chip' + (filter === k ? ' on' : '');
    b.textContent = CHIP_LABELS[k];
    b.onclick = () => { filter = k; renderChips(); renderResults(); };
    $('chips').appendChild(b);
  }
}

function iconPathFor(entity_id) {
  const e = entityMap.get(entity_id);
  return e ? e.icon : UI_ICONS.controls;
}

let dragIndex = null;

function renderControls() {
  const list = $('ctrlList');
  list.innerHTML = '';
  if (!S.controls.length) {
    list.innerHTML = '<div class="empty">No controls yet – search below to add some.</div>';
  }
  S.controls.forEach((c, i) => {
    const e = entityMap.get(c.entity_id);
    const row = document.createElement('div');
    row.className = 'ci';
    row.draggable = true;
    row.innerHTML = `
      <span class="grip" title="Drag to reorder">${svgIcon(UI_ICONS.drag)}</span>
      <span class="ico">${svgIcon(iconPathFor(c.entity_id))}</span>
      <input value="${esc(c.name)}" placeholder="${esc(e ? e.name : c.entity_id)}" maxlength="40" title="Name on the button">
      <span class="eid" title="${esc(c.entity_id)}">${esc(c.entity_id)}</span>
      <span class="acts">
        <button class="mini" data-a="up" title="Move up">${svgIcon(UI_ICONS.up)}</button>
        <button class="mini" data-a="down" title="Move down">${svgIcon(UI_ICONS.down)}</button>
        <button class="mini del" data-a="del" title="Remove">${svgIcon(UI_ICONS.del)}</button>
      </span>`;
    row.querySelector('input').addEventListener('input', (ev) => { c.name = ev.target.value; renderPreview(); markDirty(); });
    row.querySelectorAll('.mini').forEach((b) => b.addEventListener('click', () => {
      const a = b.dataset.a;
      if (a === 'del') S.controls.splice(i, 1);
      if (a === 'up' && i > 0) [S.controls[i - 1], S.controls[i]] = [S.controls[i], S.controls[i - 1]];
      if (a === 'down' && i < S.controls.length - 1) [S.controls[i + 1], S.controls[i]] = [S.controls[i], S.controls[i + 1]];
      renderControls();
      renderResults();
      markDirty();
    }));
    row.addEventListener('dragstart', () => { dragIndex = i; row.classList.add('dragging'); });
    row.addEventListener('dragend', () => { row.classList.remove('dragging'); dragIndex = null; });
    row.addEventListener('dragover', (ev) => { ev.preventDefault(); row.classList.add('over'); });
    row.addEventListener('dragleave', () => row.classList.remove('over'));
    row.addEventListener('drop', (ev) => {
      ev.preventDefault();
      row.classList.remove('over');
      if (dragIndex == null || dragIndex === i) return;
      const [moved] = S.controls.splice(dragIndex, 1);
      S.controls.splice(i, 0, moved);
      renderControls();
      markDirty();
    });
    list.appendChild(row);
  });
  renderPreview();
}

function renderResults() {
  const box = $('results');
  if (!entities.length) {
    box.innerHTML = '<div class="empty">Connect to Home Assistant (Connection, above) to choose from your entities.</div>';
    return;
  }
  const q = $('search').value.trim().toLowerCase();
  const domains = CHIP_DOMAINS[filter];
  const added = new Set(S.controls.map((c) => c.entity_id));
  const list = entities
    .filter((e) => e.controllable)
    .filter((e) => !domains || domains.includes(e.domain))
    .filter((e) => !q || e.name.toLowerCase().includes(q) || e.entity_id.includes(q))
    .slice(0, 80);
  if (!list.length) {
    box.innerHTML = '<div class="empty">Nothing matches.</div>';
    return;
  }
  box.innerHTML = '';
  for (const e of list) {
    const isAdded = added.has(e.entity_id);
    const r = document.createElement('div');
    r.className = 'res' + (isAdded ? ' added' : '');
    r.innerHTML = `<span class="ico">${svgIcon(e.icon)}</span>
      <span class="nm"><div>${esc(e.name)}</div><small>${esc(e.entity_id)} · ${esc(e.state)}</small></span>
      <span class="plus">${isAdded ? svgIcon(UI_ICONS.check) : svgIcon(UI_ICONS.plus)}</span>`;
    if (!isAdded) {
      r.onclick = () => {
        S.controls.push({ entity_id: e.entity_id, name: '', icon: '' });
        renderControls();
        renderResults();
        markDirty();
      };
    }
    box.appendChild(r);
  }
}

function renderPreview() {
  const box = $('preview');
  box.style.gridTemplateColumns = `repeat(${S.controlsColumns}, minmax(0, 1fr))`;
  box.style.gridAutoRows = '76px';
  box.innerHTML = '';
  if (!S.controls.length) {
    box.innerHTML = '<div class="note" style="grid-column:1/-1;padding:10px">Your buttons will appear here.</div>';
    return;
  }
  for (const c of S.controls) {
    const e = entityMap.get(c.entity_id);
    const on = e && ['on', 'open', 'playing', 'unlocked'].includes(e.state);
    const t = document.createElement('div');
    t.className = 'tile' + (on ? ' on' : '');
    t.innerHTML = `<div class="ic">${svgIcon(iconPathFor(c.entity_id))}</div>
      <div><div class="name">${esc(c.name || (e ? e.name : c.entity_id))}</div><div class="st">${esc(e ? cap(e.state) : '')}</div></div>`;
    box.appendChild(t);
  }
}

const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ') : '');

// --------------------------------------------------------------------------- hotkey recorder

const isMac = () => info.platform === 'darwin';

function prettyAccel(a) {
  if (!a) return 'Not set';
  return a.split('+').map((p) => ({
    CommandOrControl: isMac() ? '⌘' : 'Ctrl', Command: '⌘', Control: isMac() ? '⌃' : 'Ctrl',
    Alt: isMac() ? '⌥' : 'Alt', Shift: isMac() ? '⇧' : 'Shift', Super: info.platform === 'linux' ? 'Super' : 'Win',
  }[p] || p)).join(isMac() ? ' ' : ' + ');
}

function renderHotkey() {
  $('hotkey').textContent = prettyAccel(S.hotkey);
  $('hotkey').onclick = startRecording;
}

const CODE_KEYS = {
  Space: 'Space', Enter: 'Enter', Tab: 'Tab', Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[',
  BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/',
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Home: 'Home', End: 'End',
  PageUp: 'PageUp', PageDown: 'PageDown', Insert: 'Insert', Delete: 'Delete',
};

function keyFromCode(code) {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  if (/^Numpad[0-9]$/.test(code)) return 'num' + code.slice(6);
  return CODE_KEYS[code] || null;
}

function startRecording() {
  const btn = $('hotkey');
  const msg = $('hotkeyMsg');
  btn.classList.add('rec');
  btn.textContent = 'Press keys…';
  msg.className = 'note';
  msg.textContent = 'Esc to cancel';
  api.send('settings:pauseHotkey');

  const done = () => {
    window.removeEventListener('keydown', onKey, true);
    btn.classList.remove('rec');
    api.send('settings:resumeHotkey');
    renderHotkey();
  };

  async function onKey(e) {
    e.preventDefault();
    e.stopPropagation();
    if (['Control', 'Shift', 'Alt', 'Meta', 'OS'].includes(e.key)) return;
    if (e.code === 'Escape' && !e.ctrlKey && !e.altKey && !e.metaKey) { msg.textContent = ''; done(); return; }
    if (e.code === 'Backspace' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
      S.hotkey = '';
      msg.textContent = 'Shortcut cleared';
      markDirty();
      done();
      return;
    }
    const key = keyFromCode(e.code);
    if (!key) { msg.className = 'note bad'; msg.textContent = 'That key can’t be used.'; return; }
    const mods = [];
    if (e.ctrlKey) mods.push(isMac() ? 'Control' : 'CommandOrControl');
    if (e.metaKey) mods.push(isMac() ? 'Command' : 'Super');
    if (e.altKey) mods.push('Alt');
    if (e.shiftKey) mods.push('Shift');
    if (!mods.length && !/^F\d+$/.test(key)) {
      msg.className = 'note bad';
      msg.textContent = 'Add Ctrl, Alt, Shift' + (isMac() ? ' or ⌘' : '') + ' (or use an F-key).';
      return;
    }
    const accel = [...mods, key].join('+');
    const ok = await api.invoke('settings:tryHotkey', accel);
    if (!ok) {
      msg.className = 'note bad';
      msg.textContent = prettyAccel(accel) + ' is already used by another app. Try another.';
      return;
    }
    S.hotkey = accel;
    msg.className = 'note ok';
    msg.textContent = 'Saved when you press Save';
    markDirty();
    done();
  }
  window.addEventListener('keydown', onKey, true);
}

// --------------------------------------------------------------------------- placement

function renderDisplays() {
  const sel = $('display');
  sel.innerHTML = info.displays.map((d) =>
    `<option value="${d.id}">Display ${d.index}${d.label ? ' – ' + esc(d.label) : ''} (${d.width}×${d.height}${d.primary ? ', main' : ''})</option>`
  ).join('');
  const current = info.displays.find((d) => d.id === S.placement.displayId) || info.displays.find((d) => d.primary) || info.displays[0];
  sel.value = String(current.id);
  if (S.placement.displayId == null) S.placement.displayId = current.id;
  sel.onchange = () => {
    S.placement.displayId = Number(sel.value);
    S.placement.x = -1;
    S.placement.y = -1;
    renderPlaceInfo();
    markDirty();
  };
  renderPlaceInfo();
}

function renderPlaceInfo() {
  const p = S.placement;
  const asp = (S.cameras.find((c) => c.camera) || S.cameras[0]).aspect || [3, 4];
  const h = S.lockAspect ? Math.round((p.width * asp[1]) / asp[0]) : p.height;
  const where = p.x < 0 ? 'bottom-right corner' : `${p.x}, ${p.y} from the top-left`;
  $('placeInfo').textContent = `Camera ${p.width} × ${h}, ${where}` +
    (S.lockAspect ? ` · shape ${asp[0]}:${asp[1]}` : '');
}

async function setPosition() {
  const p = await api.invoke('settings:position', S);
  if (!p) return;
  S.placement = p;
  $('display').value = String(p.displayId);
  renderPlaceInfo();
  markDirty();
}

// --------------------------------------------------------------------------- accent

function renderSwatches() {
  const box = $('swatches');
  box.innerHTML = '';
  for (const c of ACCENTS) {
    const b = document.createElement('button');
    b.className = 'sw' + (S.accent.toLowerCase() === c ? ' on' : '');
    b.style.background = c;
    b.title = c;
    b.onclick = () => { S.accent = c; setAccent(c); renderSwatches(); markDirty(); };
    box.appendChild(b);
  }
  const pick = document.createElement('input');
  pick.type = 'color';
  pick.value = S.accent;
  pick.title = 'Custom colour';
  pick.oninput = () => { S.accent = pick.value; setAccent(pick.value); markDirty(); };
  box.appendChild(pick);
}

// --------------------------------------------------------------------------- frame & shadow

const FRAMES = [
  ['none', 'None'], ['minimal', 'Minimal'], ['accent', 'Accent'],
  ['glow', 'Glow'], ['gradient', 'Gradient'], ['bezel', 'Bezel'],
];

function renderFrames() {
  const box = $('frames');
  box.innerHTML = '';
  for (const [k, label] of FRAMES) {
    const b = document.createElement('button');
    b.className = 'fp' + (S.frameStyle === k ? ' on' : '') + (k === 'bezel' ? ' frame-bezel-preview' : '');
    b.innerHTML = `<div class="card frame-${k} shadow-${S.shadowStrength}"><div class="shot"></div><div class="row-t"></div></div><span>${label}</span>`;
    b.onclick = () => { S.frameStyle = k; renderFrames(); markDirty(); };
    box.appendChild(b);
  }
}

function renderShadows() {
  const box = $('shadows');
  box.innerHTML = '';
  for (const [k, label] of [['none', 'None'], ['soft', 'Soft'], ['strong', 'Strong']]) {
    const b = document.createElement('button');
    b.textContent = label;
    b.className = S.shadowStrength === k ? 'on' : '';
    b.onclick = () => { S.shadowStrength = k; renderShadows(); renderFrames(); markDirty(); };
    box.appendChild(b);
  }
}

// --------------------------------------------------------------------------- updates

const POLICIES = [
  ['auto', 'Auto-update when a new version is available', 'Downloads quietly, then installs and restarts when the overlay isn’t showing'],
  ['notify', 'Notify me when an update is available', 'A notification and tray item – install with one click'],
  ['manual', 'Download and install myself', 'Tells you and opens the GitHub download page; never installs anything'],
  ['off', 'Stay on this version', 'No automatic checks (you can still check here)'],
];

function renderPolicy() {
  const box = $('policy');
  box.innerHTML = '';
  if (!S.updatePolicy) S.updatePolicy = 'notify';
  for (const [k, title, desc] of POLICIES) {
    let d = desc;
    if (info.updateMode !== 'auto' && (k === 'auto' || k === 'notify')) {
      d = 'This build can’t install updates itself, so you’ll get the download page instead';
    }
    const b = document.createElement('button');
    b.className = 'pol' + (S.updatePolicy === k ? ' on' : '');
    b.innerHTML = `<span class="rb"></span><span><b>${title}</b><small>${d}</small></span>`;
    b.onclick = () => { S.updatePolicy = k; renderPolicy(); markDirty(); };
    box.appendChild(b);
  }
}

function setupUpdates() {
  const auto = info.updateMode === 'auto';
  renderPolicy();
  $('updMode').textContent = auto
    ? 'This copy can install updates from GitHub'
    : (info.platform === 'darwin'
      ? 'Mac apps need a paid Apple signature to update themselves, so new versions are downloaded from GitHub'
      : 'This copy (portable, .deb or source) is updated by downloading the new version from GitHub');
  $('updCheck').onclick = () => api.invoke('update:check');
  $('updInstall').onclick = () => api.send('update:install');
  api.on('update:state', renderUpdate);
  renderUpdate(info.update);
}

function renderUpdate(u) {
  if (!u) return;
  const auto = u.canInstall;
  const st = $('updStatus');
  const btn = $('updInstall');
  st.className = 'note';
  btn.classList.add('hidden');
  $('updCheck').disabled = ['checking', 'downloading'].includes(u.status);
  switch (u.status) {
    case 'checking': st.textContent = 'Checking…'; break;
    case 'none': st.className = 'note ok'; st.textContent = `You’re up to date (version ${info.version}).`; break;
    case 'available':
      st.className = 'note warn';
      st.textContent = `Version ${u.version} is available.`;
      btn.textContent = auto ? `Install ${u.version}` : `Download ${u.version}`;
      btn.classList.remove('hidden');
      break;
    case 'downloading': st.textContent = `Downloading ${u.version || 'update'}… ${u.progress || 0}%`; break;
    case 'ready':
      st.className = 'note ok';
      st.textContent = `Version ${u.version} is downloaded.`;
      btn.textContent = 'Restart and install';
      btn.classList.remove('hidden');
      break;
    case 'error': st.className = 'note bad'; st.textContent = 'Update check failed: ' + (u.message || 'unknown error'); break;
    default: st.textContent = `Version ${info.version}.`;
  }
}

// --------------------------------------------------------------------------- save

async function save() {
  const msg = $('saveMsg');
  try {
    const r = await api.invoke('settings:save', {
      settings: S,
      token: $('token').value.trim(),
      openAtLogin: $('openAtLogin').checked,
    });
    if ($('token').value.trim()) {
      $('token').value = '';
      $('token').placeholder = 'Saved – leave blank to keep it';
      S.hasToken = true;
    }
    dirty = false;
    msg.className = r.hotkeyOk ? 'note ok' : 'note bad';
    msg.textContent = r.hotkeyOk ? 'Saved' : 'Saved, but the shortcut couldn’t be registered (another app may use it).';
    if (!entities.length && S.hasToken) loadEntities(false);
  } catch (e) {
    msg.className = 'note bad';
    msg.textContent = 'Couldn’t save: ' + cleanErr(e);
  }
}

window.addEventListener('beforeunload', (e) => {
  if (dirty) { e.preventDefault(); e.returnValue = ''; }
});
