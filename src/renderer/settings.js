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
  bindField('haUrlRemote');
  bindCheck('connectionNotices');
  $('detectRemote').onclick = async () => {
    const row = $('remoteMsgRow'), msg = $('remoteMsg');
    row.classList.remove('hidden');
    msg.className = 'note';
    msg.textContent = 'Asking Home Assistant…';
    try {
      const url = await api.invoke('settings:detectRemote');
      if (url) {
        $('haUrlRemote').value = url;
        S.haUrlRemote = url;
        markDirty();
        msg.className = 'note ok';
        msg.textContent = 'Found your Home Assistant Link address. Press Save to use it.';
      } else {
        msg.className = 'note warn';
        msg.textContent = 'Home Assistant Link’s remote access isn’t turned on. Turn it on in Home Assistant (Settings › Home Assistant Link), or type another https address.';
      }
    } catch (e) {
      msg.className = 'note bad';
      msg.textContent = 'Couldn’t ask: ' + cleanErr(e);
    }
  };
  builtInSounds = (await api.invoke('chime:list')).filter((x) => x.builtIn);
  if (!Array.isArray(S.customSounds)) S.customSounds = [];
  setupChime();
  renderCams();
  $('addCam').onclick = () => {
    if (S.cameras.length >= 4) return;
    S.cameras.push({ camera: '', trigger: '', title: 'Camera ' + (S.cameras.length + 1), aspect: [16, 9], live: 'auto' });
    renderCams();
    markDirty();
  };
  bindField('showSeconds', (v) => parseInt(v, 10) || 60);
  ['playChime', 'streamAudio', 'showControlsOnRing', 'lockAspect', 'cameraNotices'].forEach((k) => bindCheck(k));
  setupUpdates();
  $('openAtLogin').checked = !!info.openAtLogin;
  $('openAtLogin').addEventListener('change', () => { $('startMode').disabled = !$('openAtLogin').checked; markDirty(); });
  if (info.platform === 'darwin') {
    $('startMode').options[0].textContent = 'Stay in the menu bar';
    $('startMode').options[1].textContent = 'Stay in the menu bar and say it’s running';
  }
  $('startMode').value = S.startMode || 'tray';
  $('startMode').disabled = !info.openAtLogin;
  $('startMode').addEventListener('change', () => { S.startMode = $('startMode').value; markDirty(); });
  $('trayClick').value = S.trayClick || 'both';
  $('trayClick').addEventListener('change', (e) => { S.trayClick = e.target.value; markDirty(); });
  // On a Mac, clicking the menu bar icon opens its menu.
  $('trayClickRow').classList.toggle('hidden', info.platform === 'darwin');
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
  setupTimers();
  setupMedia();
  setupControlsWindow();
  setupPages();
  setupTheme();
  setupDashboard();
  $('exportSettings').onclick = async () => {
    const msg = $('fileMsg');
    if (dirty) { msg.className = 'note warn'; msg.textContent = 'Save your changes first – the export uses the saved settings.'; return; }
    try {
      const r = await api.invoke('settings:export');
      if (r.ok) { msg.className = 'note ok'; msg.textContent = `Exported${r.withToken ? ' (with the access token – keep the file private)' : ''}.`; }
    } catch (e) { msg.className = 'note bad'; msg.textContent = 'Couldn’t export: ' + cleanErr(e); }
  };
  $('importSettings').onclick = async () => {
    const msg = $('fileMsg');
    const was = dirty;
    dirty = false; // the window reloads with the imported settings, without asking to keep changes
    try {
      const r = await api.invoke('settings:import');
      if (!r.ok) dirty = was;
    } catch (e) { dirty = was; msg.className = 'note bad'; msg.textContent = cleanErr(e); }
  };
  setupNotifications();
  setupHistory();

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
  // A timer dragged on screen is saved straight away; keep this window's copy in step.
  api.on('settings:timerPlacement', (p) => { S.timers.placement = p; renderTimerPos(); });
  api.on('settings:controlsPlacement', (p) => { S.controlsPlacement = p; renderCtrlPos(); });
  // The camera dragged by its title bar: keep this window's copy in step.
  api.on('settings:placementMoved', (p) => { S.placement = { ...S.placement, ...p }; renderPlaceInfo(); });
  api.on('settings:mediaPlacement', (p) => { S.media.placement = p; renderMediaPos(); });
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
  dot.className = 'cdot' + (/^Connected/.test(text) ? ' ok' : /rejected|reach|No access/.test(text) ? ' bad' : '');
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
    $('camNeed').innerHTML = '';
    if (!entities.some((e) => e.domain === 'camera')) $('camNeed').appendChild(NEEDS.cameras());
    fillDatalist('stillList', entities.filter((e) => e.domain === 'camera' || e.domain === 'image'));
    fillDatalist('alertEntityList', entities.filter((e) => !['automation', 'script', 'scene', 'update', 'button', 'zone', 'conversation', 'tts', 'stt', 'wake_word'].includes(e.domain)));
    fillDatalist('parcelList', parcelSensors());
    renderAlerts();
    renderDndFollow();
    loadTimerSources();
    loadDashboards();
    renderMedia();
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
        <button class="mini play" data-play title="Play">${svgIcon(UI_ICONS.play)}</button></div></div>
      <label class="row"><span class="lbl">Show<small>Use pictures for cameras without live view (WebRTC), or ones you keep from streaming</small></span>
        <select data-live>
          <option value="auto"${c.live !== 'pictures' ? ' selected' : ''}>Live video, or pictures if it can't</option>
          <option value="pictures"${c.live === 'pictures' ? ' selected' : ''}>Pictures only, every 3 seconds</option>
        </select></label>
      <label class="row"><span class="lbl">Picture for History<small>Optional – a camera or image entity that gives a real still when it rings (battery cameras often only give one this way)</small></span>
        <input data-k="still" list="stillList" spellcheck="false" placeholder="Same as the camera" value="${esc(c.still || '')}"></label>`;
    card.querySelector('[data-live]').addEventListener('change', (e) => { c.live = e.target.value; markDirty(); });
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
    renderTimerSound();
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
  if (S.timers.sound === id) S.timers.sound = 'beeps';
  renderChime();
  renderCams();
  renderTimerSound();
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
        ${S.controlPages.length > 1 ? `<select class="page-sel" title="Page">${S.controlPages.map((p) => `<option${p === (c.page || S.controlPages[0]) ? ' selected' : ''}>${esc(p)}</option>`).join('')}</select>` : ''}
        <button class="mini" data-a="up" title="Move up">${svgIcon(UI_ICONS.up)}</button>
        <button class="mini" data-a="down" title="Move down">${svgIcon(UI_ICONS.down)}</button>
        <button class="mini del" data-a="del" title="Remove">${svgIcon(UI_ICONS.del)}</button>
      </span>`;
    row.querySelector('input').addEventListener('input', (ev) => { c.name = ev.target.value; renderPreview(); markDirty(); });
    const ps = row.querySelector('.page-sel');
    if (ps) ps.addEventListener('change', () => { c.page = ps.value; renderPreview(); markDirty(); });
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
  box.classList.toggle('wide-thermo', S.controlsColumns >= 3);
  box.style.gridAutoRows = '76px';
  box.innerHTML = '';
  if (!S.controls.length) {
    box.innerHTML = '<div class="note" style="grid-column:1/-1;padding:10px">Your buttons will appear here.</div>';
    return;
  }
  // With pages: show one page's buttons, with the tabs above.
  const pages = S.controlPages.length > 1 ? S.controlPages : [];
  const shown = pages.length ? S.controls.filter((c) => (c.page || pages[0]) === previewPage()) : S.controls;
  if (pages.length) {
    const tabs = document.createElement('div');
    tabs.className = 'tabs';
    tabs.style.gridColumn = '1 / -1';
    tabs.style.padding = '0';
    for (const p of pages) {
      const b = document.createElement('button');
      b.className = 'tab' + (p === previewPage() ? ' on' : '');
      b.textContent = p;
      b.onclick = () => { prevPage = p; renderPreview(); };
      tabs.appendChild(b);
    }
    box.appendChild(tabs);
  }
  for (const c of shown) {
    const e = entityMap.get(c.entity_id);
    const on = e && ['on', 'open', 'playing', 'unlocked', 'heat', 'cool', 'heat_cool', 'auto', 'home'].includes(e.state);
    const thermo = c.entity_id.startsWith('climate.');
    const t = document.createElement('div');
    t.className = 'tile' + (on ? ' on' : '') + (thermo ? ' thermo' : '');
    t.innerHTML = `<div class="ic">${svgIcon(iconPathFor(c.entity_id))}</div>
      <div><div class="name">${esc(c.name || (e ? e.name : c.entity_id))}</div><div class="st">${esc(e ? cap(e.state) : '')}</div></div>
      ${thermo ? '<div class="adj"><span class="arrow">+</span><span class="arrow">−</span></div>' : ''}`;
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

// Both shortcuts (the overlay's and the media player's) use the same recorder.
// The media player's shortcut appears twice (here and in its own section); both edit S.media.hotkey.
const view = (k) => ({ get: () => S.hotkeys[k], set: (v) => { S.hotkeys[k] = v; } });
const mediaKey = { get: () => S.media.hotkey, set: (v) => { S.media.hotkey = v; } };
const HOTKEYS = {
  camera: { btn: 'hkCamera', msg: 'hkCameraMsg', name: 'camera overlay', ...view('camera') },
  both: { btn: 'hkBoth', msg: 'hkBothMsg', name: 'camera with quick controls', ...view('both') },
  controls: { btn: 'hkControls', msg: 'hkControlsMsg', name: 'quick controls', ...view('controls') },
  media: { btn: 'hkMedia', msg: 'hkMediaMsg', name: 'media player', ...mediaKey },
  dashboard: { btn: 'hkDash', msg: 'hkDashMsg', name: 'dashboard popup', ...view('dashboard') },
  media2: { btn: 'mediaHotkey', msg: 'mediaHotkeyMsg', name: 'media player', ...mediaKey },
};

function renderHotkey() {
  for (const [which, h] of Object.entries(HOTKEYS)) {
    $(h.btn).textContent = prettyAccel(h.get());
    $(h.btn).onclick = () => startRecording(which);
  }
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

function startRecording(which) {
  const h = HOTKEYS[which];
  // Another view already using these keys (the two media boxes are the same setting).
  const usedBy = (accel) => Object.entries(HOTKEYS).find(([k, o]) => k !== which && o.get() === accel && o.get !== h.get &&
    !(['media', 'media2'].includes(k) && ['media', 'media2'].includes(which)));
  const btn = $(h.btn);
  const msg = $(h.msg);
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
      h.set('');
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
    const clash = usedBy(accel);
    if (clash) {
      msg.className = 'note bad';
      msg.textContent = prettyAccel(accel) + ' is already the ' + clash[1].name + ' shortcut.';
      return;
    }
    const ok = accel === h.get() || await api.invoke('settings:tryHotkey', accel);
    if (!ok) {
      msg.className = 'note bad';
      msg.textContent = prettyAccel(accel) + ' is already used by another app. Try another.';
      return;
    }
    h.set(accel);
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

// --------------------------------------------------------------------------- timers

const T_THEMES = [
  ['flip', 'Flip clock', '<div class="tt-flip"><b>1</b><b>2</b><i>:</i><b>3</b><b>4</b></div>'],
  ['glass', 'Glass', '<div class="tt-glass">12:34</div>'],
  ['led', 'LED kitchen timer', '<div class="tt-led">12:34</div>'],
  ['nixie', 'Nixie tubes', '<div class="tt-nixie"><b>1</b><b>2</b><i></i><b>3</b><b>4</b></div>'],
  ['ring', 'Progress ring', '<svg viewBox="0 0 40 40" class="tt-ring"><circle cx="20" cy="20" r="16"/><circle cx="20" cy="20" r="16" class="p"/></svg>'],
  ['dial', 'Egg-timer dial', '<svg viewBox="0 0 40 40" class="tt-dial"><circle cx="20" cy="20" r="17"/><path d="M20,20L20,6A14,14 0 0,1 33.3,24.3Z"/><line x1="20" y1="20" x2="33.3" y2="24.3"/></svg>'],
];
const T_ANIMS = [
  ['none', 'None'], ['pulse', 'Pulse'], ['fireworks', 'Fireworks'], ['wave', 'Liquid wave'],
  ['ripples', 'Ripples'], ['shake', 'Shake'], ['rainbow', 'Rainbow glow'],
];
let timerSources = [];

function segButtons(boxId, options, get, set) {
  const box = $(boxId);
  box.innerHTML = '';
  for (const [k, label] of options) {
    const b = document.createElement('button');
    b.textContent = label;
    b.className = get() === k ? 'on' : '';
    b.onclick = () => { set(k); segButtons(boxId, options, get, set); markDirty(); };
    box.appendChild(b);
  }
}

function setupTimers() {
  const T = S.timers;
  $('tEnabled').checked = T.enabled !== false;
  $('tEnabled').onchange = () => { T.enabled = $('tEnabled').checked; markDirty(); };
  segButtons('tShow', [['countdown', 'Count down from the start'], ['finished', 'Only when it finishes']], () => T.show, (v) => { T.show = v; });
  segButtons('tSize', [['small', 'Small'], ['medium', 'Medium'], ['large', 'Large']], () => T.size, (v) => { T.size = v; });
  segButtons('tAnimWhen', [['always', 'Always'], ['muted', 'Only when the sound is off']], () => T.animateWhen, (v) => { T.animateWhen = v; });
  renderTimerThemes();
  renderTimerAnims();
  setupColourWheel();

  $('tAll').checked = !T.sources.length;
  $('tAll').onchange = () => {
    T.sources = $('tAll').checked ? [] : timerSources.map((x) => x.entity_id);
    renderTimerSources();
    markDirty();
  };

  $('tPlay').innerHTML = svgIcon(UI_ICONS.play);
  renderTimerSound();
  $('tSound').onchange = (e) => { T.sound = e.target.value; markDirty(); if (T.sound !== 'none') previewTimerSound(); };
  $('tPlay').onclick = previewTimerSound;
  $('tVolume').value = T.volume ?? 80;
  $('tVolVal').textContent = (T.volume ?? 80) + '%';
  $('tVolume').oninput = (e) => { T.volume = parseInt(e.target.value, 10); $('tVolVal').textContent = T.volume + '%'; markDirty(); };
  $('tVolume').onchange = previewTimerSound;
  $('tRepeat').checked = T.repeat !== false;
  $('tRepeat').onchange = () => { T.repeat = $('tRepeat').checked; markDirty(); };
  $('tClear').checked = T.clearInHa !== false;
  $('tClear').onchange = () => { T.clearInHa = $('tClear').checked; markDirty(); };
  $('tNotify').checked = !!T.notify;
  $('tNotify').onchange = () => { T.notify = $('tNotify').checked; markDirty(); };

  $('tCorner').onclick = () => { T.placement = { displayId: null, x: -1, y: -1 }; renderTimerPos(); markDirty(); };
  $('tSetPos').onclick = async () => {
    const p = await api.invoke('settings:timerPosition', S);
    if (!p) return;
    S.timers.placement = p;
    renderTimerPos();
    markDirty();
  };
  renderTimerPos();
  $('tPreview').onclick = () => api.send('timers:preview', S);
  loadTimerSources();
}

// ---- colour wheel for the timer numbers (hue around the wheel, strength outwards, brightness slider)

const cw = { h: 0, s: 1, v: 1 };
const CW_SWATCHES = ['#ffffff', '#ff3b2f', '#ff8a1f', '#ffd166', '#4cd18a', '#26c6da', '#4fc3f7', '#7c8cff', '#b388ff', '#ff6fae'];

function hsvToHex(h, s, v) {
  const f = (n) => {
    const k = (n + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return '#' + [f(5), f(3), f(1)].map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('');
}

function hexToHsv(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: (h * 60 + 360) % 360, s: max ? d / max : 0, v: max };
}

function drawWheel() {
  const cv = $('cwWheel');
  const c = cv.getContext('2d');
  const W = cv.width, R = W / 2;
  const img = c.createImageData(W, W);
  for (let y = 0; y < W; y++) {
    for (let x = 0; x < W; x++) {
      const dx = x - R, dy = y - R, d = Math.sqrt(dx * dx + dy * dy);
      const i = (y * W + x) * 4;
      if (d > R) { img.data[i + 3] = 0; continue; }
      const hex = hsvToHex((Math.atan2(dy, dx) * 180 / Math.PI + 450) % 360, d / R, cw.v);
      const n = parseInt(hex.slice(1), 16);
      img.data[i] = n >> 16; img.data[i + 1] = (n >> 8) & 255; img.data[i + 2] = n & 255;
      img.data[i + 3] = d > R - 1.5 ? Math.round((R - d) / 1.5 * 255) : 255;
    }
  }
  c.putImageData(img, 0, 0);
}

function placeKnob() {
  const a = (cw.h - 90) * Math.PI / 180;
  const k = $('cwKnob');
  k.style.left = (50 + Math.cos(a) * cw.s * 50) + '%';
  k.style.top = (50 + Math.sin(a) * cw.s * 50) + '%';
  k.style.background = hsvToHex(cw.h, cw.s, cw.v);
}

function setDigit(hex, fromWheel) {
  S.timers.digitColor = hex;
  if (hex && !fromWheel) {
    const v = hexToHsv(hex);
    const redraw = Math.abs(v.v - cw.v) > 0.001;
    Object.assign(cw, v);
    $('cwBright').value = Math.round(cw.v * 100);
    if (redraw) drawWheel();
  }
  renderDigit();
  markDirty();
}

function renderDigit() {
  const hex = S.timers.digitColor || '';
  $('cwPrev').style.background = hex || 'repeating-linear-gradient(45deg,#444 0 4px,#2a2a2a 4px 8px)';
  if (document.activeElement !== $('cwHex')) $('cwHex').value = hex || '';
  $('cwHex').placeholder = 'Design’s own';
  $('cwKnob').classList.toggle('hidden', !hex);
  if (hex) placeKnob();
  $('tDigitDefault').disabled = !hex;
  const box = $('tThemes');
  if (hex) box.style.setProperty('--tdigit', hex);
  else box.style.removeProperty('--tdigit');
}

function setupColourWheel() {
  if (S.timers.digitColor) Object.assign(cw, hexToHsv(S.timers.digitColor));
  $('cwBright').value = Math.round(cw.v * 100);
  drawWheel();
  const wheel = $('cwWheel');
  const pick = (e) => {
    const r = wheel.getBoundingClientRect();
    const dx = e.clientX - r.left - r.width / 2, dy = e.clientY - r.top - r.height / 2;
    cw.h = (Math.atan2(dy, dx) * 180 / Math.PI + 450) % 360;
    cw.s = Math.min(1, Math.sqrt(dx * dx + dy * dy) / (r.width / 2));
    setDigit(hsvToHex(cw.h, cw.s, cw.v), true);
  };
  wheel.addEventListener('pointerdown', (e) => { wheel.setPointerCapture(e.pointerId); pick(e); });
  wheel.addEventListener('pointermove', (e) => { if (wheel.hasPointerCapture(e.pointerId)) pick(e); });
  $('cwBright').addEventListener('input', (e) => {
    cw.v = parseInt(e.target.value, 10) / 100;
    drawWheel();
    if (S.timers.digitColor) setDigit(hsvToHex(cw.h, cw.s, cw.v), true);
  });
  $('cwHex').addEventListener('change', (e) => {
    let v = e.target.value.trim();
    if (v && v[0] !== '#') v = '#' + v;
    if (/^#[0-9a-f]{6}$/i.test(v)) setDigit(v.toLowerCase());
    else if (!v) setDigit('');
    else renderDigit();
  });
  $('cwSwatches').innerHTML = CW_SWATCHES.map((c) => `<button class="sw" style="background:${c}" data-c="${c}" title="${c}"></button>`).join('');
  $('cwSwatches').querySelectorAll('button').forEach((b) => { b.onclick = () => setDigit(b.dataset.c); });
  $('tDigitDefault').onclick = () => setDigit('');
  renderDigit();
}

function renderTimerPos() {
  const p = S.timers.placement || {};
  let where = 'Top-right corner';
  if (p.x >= 0) {
    const n = (info.displays || []).findIndex((d) => d.id === p.displayId);
    where = `${p.x}, ${p.y} from the top-left` + (n >= 0 && info.displays.length > 1 ? ` of display ${n + 1}` : '');
  }
  $('tPosInfo').textContent = where;
}

function renderTimerThemes() {
  const box = $('tThemes');
  box.innerHTML = '';
  for (const [k, label, sample] of T_THEMES) {
    const b = document.createElement('button');
    b.className = 'tt' + (S.timers.theme === k ? ' on' : '');
    b.innerHTML = `<div class="tt-face">${sample}</div><span>${label}</span>`;
    b.onclick = () => { S.timers.theme = k; renderTimerThemes(); markDirty(); };
    box.appendChild(b);
  }
}

function renderTimerAnims() {
  const box = $('tAnims');
  box.innerHTML = '';
  for (const [k, label] of T_ANIMS) {
    const b = document.createElement('button');
    b.className = 'ta ta-' + k + (S.timers.animation === k ? ' on' : '');
    b.innerHTML = `<span class="ta-demo"><i></i></span>${label}`;
    b.onclick = () => { S.timers.animation = k; renderTimerAnims(); markDirty(); };
    box.appendChild(b);
  }
}

function renderTimerSound() {
  const T = S.timers;
  $('tSound').innerHTML = `<option value="none"${T.sound === 'none' ? ' selected' : ''}>None – silent</option>` + soundOptions(T.sound);
}

async function previewTimerSound() {
  const T = S.timers;
  if (!T.sound || T.sound === 'none') return;
  try {
    const url = await api.invoke('chime:data', { id: T.sound, customSounds: S.customSounds });
    if (previewAudio) previewAudio.pause();
    previewAudio = new Audio(url);
    previewAudio.volume = (T.volume ?? 80) / 100;
    await previewAudio.play();
  } catch { /* ignore */ }
}

async function loadTimerSources() {
  try {
    const r = await api.invoke('timers:sources');
    timerSources = r.list || [];
  } catch {
    timerSources = [];
  }
  renderTimerSources();
}

function renderTimerSources() {
  const T = S.timers;
  const box = $('tSources');
  const all = !T.sources.length;
  if (!timerSources.length) {
    box.innerHTML = '<div class="note">No timers found yet. Voice assistants show up once Home Assistant is 2026.12 or newer; timer helpers are under Settings › Devices &amp; services › Helpers in Home Assistant.</div>';
    return;
  }
  box.innerHTML = timerSources.map((x) => `<label class="tsrc-item${all ? ' dim' : ''}"><input type="checkbox" data-id="${esc(x.entity_id)}"${all || T.sources.includes(x.entity_id) ? ' checked' : ''}${all ? ' disabled' : ''}>
      <span>${esc(x.name)}</span><small>${x.kind === 'list' ? 'Voice assistant timers' : 'Timer helper'} · ${esc(x.entity_id)}</small></label>`).join('');
  box.querySelectorAll('input').forEach((inp) => inp.addEventListener('change', () => {
    const id = inp.dataset.id;
    T.sources = T.sources.filter((x) => x !== id);
    if (inp.checked) T.sources.push(id);
    markDirty();
  }));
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
  renderUpdateEvery();
}

function renderUpdateEvery() {
  const sel = $('updEvery');
  sel.value = String(S.updateEvery || 6);
  if (!sel.value) sel.value = '6';
  const off = S.updatePolicy === 'off';
  sel.disabled = off;
  $('updEveryNote').textContent = off
    ? 'Off while you stay on this version'
    : S.updatePolicy === 'auto' && info.updateMode === 'auto'
      ? 'New versions download and install by themselves'
      : 'A notification tells you when one is out';
}

function setupUpdates() {
  const auto = info.updateMode === 'auto';
  renderPolicy();
  $('updMode').textContent = auto
    ? 'This copy can install updates from GitHub'
    : (info.platform === 'darwin'
      ? 'Mac apps need a paid Apple signature to update themselves, so new versions are downloaded from GitHub'
      : 'This copy (portable, .deb or source) is updated by downloading the new version from GitHub');
  $('updEvery').onchange = () => { S.updateEvery = parseInt($('updEvery').value, 10); markDirty(); };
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

// --------------------------------------------------------------------------- notifications

let phoneServices = null; // notify services of the Home Assistant app on phones
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// What on/off mean for common kinds of binary sensor.
const BINARY_WORDS = {
  door: ['Opened', 'Closed'], window: ['Opened', 'Closed'], opening: ['Opened', 'Closed'], garage_door: ['Opened', 'Closed'],
  motion: ['Motion detected', 'Motion cleared'], occupancy: ['Occupied', 'Clear'], presence: ['Home', 'Away'],
  moisture: ['Wet', 'Dry'], smoke: ['Smoke detected', 'Clear'], problem: ['Problem', 'OK'], running: ['Running', 'Not running'],
  plug: ['Plugged in', 'Unplugged'], power: ['Power on', 'Power off'], battery: ['Low', 'Normal'], lock: ['Unlocked', 'Locked'],
};

// Mail and Packages names its sensors …mail_<courier>_delivering/delivered (often with the area in front).
const parcelSensors = () => entities.filter((e) => e.domain === 'sensor'
  && /(mail_and_packages|_mail_|^sensor\.mail_|parcel|package|deliver)/.test(e.entity_id)
  && !/(image|path|url|code|window)/.test(e.entity_id)
  && (e.state === '' || !Number.isNaN(Number(e.state))));
// Appliances that report what they're doing (Home Connect, SmartThings, LG ThinQ, Miele…).
const applianceSensors = () => entities.filter((e) => /(wash|dryer|dish|laundry|oven|appliance|operation_state|program|cycle)/.test(e.entity_id)
  && ['sensor', 'binary_sensor', 'select', 'switch'].includes(e.domain));

/**
 * "You need X in Home Assistant first": a box with what's missing, the steps, and buttons that
 * open the right page. Buttons with a path open it on the person's own Home Assistant.
 */
function needBox(title, steps, buttons = []) {
  const base = String(S.haUrl || '').replace(/\/+$/, '');
  const box = document.createElement('div');
  box.className = 'need';
  box.innerHTML = `<div class="need-t">${svgIcon(UI_ICONS.alert)}<b>${esc(title)}</b></div>
    <ol>${steps.map((s) => `<li>${s}</li>`).join('')}</ol>
    <div class="inline wrap">${buttons.map((b, i) => `<button class="btn${i === 0 ? ' primary' : ''}" data-i="${i}">${esc(b.label)}</button>`).join('')}</div>`;
  box.querySelectorAll('[data-i]').forEach((el) => el.addEventListener('click', () => {
    const b = buttons[+el.dataset.i];
    api.send('app:openExternal', b.path ? base + b.path : b.url);
  }));
  return box;
}
const NEEDS = {
  parcels: () => needBox('Parcel tracking isn’t set up in Home Assistant yet', [
    'In Home Assistant, open <b>Settings › Marketplace</b> (HACS on versions before 2026.11), search for <b>Mail and Packages</b> and download it, then restart Home Assistant.',
    'Go to <b>Settings › Devices &amp; services › Add integration</b>, choose <b>Mail and Packages</b> and sign in to the email account your delivery emails arrive in.',
    'Come back here and add <b>Parcel updates</b> again – its sensors will be listed.',
  ], [
    { label: 'Open Home Assistant', path: '/config/integrations/dashboard' },
    { label: 'About Mail and Packages', url: 'https://github.com/moralmunky/Home-Assistant-Mail-And-Packages' },
  ]),
  appliances: () => needBox('No appliances found in Home Assistant', [
    'Your washing machine, dryer or dishwasher has to be in Home Assistant first. Add its maker’s integration: <b>Home Connect</b> (Bosch, Siemens, Neff), <b>SmartThings</b> (Samsung), <b>LG ThinQ</b>, <b>Miele</b> and others.',
    'Not a smart appliance? A smart plug that measures power works too – alert when its power drops.',
    'The alert below is added anyway – pick the sensor once it’s there.',
  ], [
    { label: 'Add Home Connect', path: '/_my_redirect/config_flow_start?domain=home_connect' },
    { label: 'Add SmartThings', path: '/_my_redirect/config_flow_start?domain=smartthings' },
    { label: 'Add LG ThinQ', path: '/_my_redirect/config_flow_start?domain=lg_thinq' },
    { label: 'Other integrations', path: '/config/integrations/dashboard' },
  ]),
  phones: () => needBox('No phones with the Home Assistant app', [
    'Install the <b>Home Assistant</b> app on your phone (Google Play or the App Store) and sign in to this Home Assistant.',
    'Allow notifications when it asks. The phone then shows up here.',
  ], [
    { label: 'Getting started with the app', url: 'https://companion.home-assistant.io/docs/getting_started/' },
  ]),
  phoneDnd: () => needBox('No phone Do not disturb sensor in Home Assistant', [
    'In the Home Assistant app on your phone: <b>Settings › Companion app › Manage sensors</b>.',
    'Android: turn on <b>Do Not Disturb sensor</b>. iPhone: turn on <b>Focus</b> (and allow Focus status when asked).',
    'It appears here a moment later (use <b>Test connection</b> under Connection to refresh).',
  ], [
    { label: 'About the app’s sensors', url: 'https://companion.home-assistant.io/docs/core/sensors' },
  ]),
  media: () => needBox('No media players found in Home Assistant', [
    'Add the integration for your speakers or music: <b>Music Assistant</b>, <b>Spotify</b>, <b>Google Cast</b>, <b>Sonos</b>…',
  ], [
    { label: 'Add Music Assistant', path: '/_my_redirect/config_flow_start?domain=music_assistant' },
    { label: 'Other integrations', path: '/config/integrations/dashboard' },
  ]),
  cameras: () => needBox('No cameras found in Home Assistant', [
    'Add your doorbell or camera’s integration in Home Assistant first (for example <b>Google Nest</b>, <b>Ring</b>, <b>Reolink</b>, <b>UniFi Protect</b>).',
  ], [
    { label: 'Open Home Assistant', path: '/config/integrations/dashboard' },
  ]),
};
const newId = () => Math.random().toString(36).slice(2, 10);

function setupNotifications() {
  if (!Array.isArray(S.alerts)) S.alerts = [];
  const add = (a) => {
    S.alerts.push({ id: newId(), name: '', entity_id: '', when: 'to', to: '', title: '', message: '', phone: [], always: false, enabled: true, ...a });
    renderAlerts();
    markDirty();
    const cards = document.querySelectorAll('#alertList .alert-card');
    if (cards.length) cards[cards.length - 1].scrollIntoView({ behavior: 'smooth', block: 'center' });
  };
  const showNeed = (key) => {
    const box = $('alertNeed');
    box.innerHTML = '';
    if (key) { box.appendChild(NEEDS[key]()); box.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
  };
  $('addParcel').onclick = () => {
    if (!entities.length) { $('alertNote').className = 'note warn'; $('alertNote').textContent = 'Connect to Home Assistant first (Connection › Test connection).'; return; }
    const list = parcelSensors();
    if (!list.length) { showNeed('parcels'); return; }
    showNeed(null);
    const first = list.find((e) => /delivering|transit/.test(e.entity_id)) || list[0];
    add({ name: 'Parcel updates', entity_id: first.entity_id, when: 'up', title: 'Parcel update', message: '{name}: {state}' });
  };
  $('addAppliance').onclick = () => {
    showNeed(entities.length && !applianceSensors().length ? 'appliances' : null);
    const first = applianceSensors().find((e) => e.options && e.options.length);
    add({ name: 'Washing machine finished', entity_id: first ? first.entity_id : '', title: '{name}', message: 'Finished' });
  };
  $('addAlert').onclick = () => add({});

  $('haMessages').checked = S.haMessages !== false;
  $('haMessages').onchange = (e) => { S.haMessages = e.target.checked; markDirty(); };
  api.invoke('alerts:computerName').then((host) => {
    $('eventExample').textContent = `action: event.fire\ndata:\n  event_type: ha_overlay_notify\n  event_data:\n    title: Washing machine\n    message: It's finished\n    image: camera.front_door   # optional\n    computer: ${host}   # optional – only this PC\n    important: false    # true shows during Do not disturb`;
  });

  // Do not disturb
  const d = S.dnd;
  $('dndEnabled').checked = !!d.enabled;
  $('dndFrom').value = d.from;
  $('dndTo').value = d.to;
  $('dndRings').checked = d.holdRings !== false;
  $('dndAlerts').checked = d.holdAlerts !== false;
  $('dndPhone').checked = !!d.holdPhone;
  $('dndEnabled').onchange = (e) => { d.enabled = e.target.checked; renderDnd(); markDirty(); };
  $('dndFrom').onchange = (e) => { d.from = e.target.value || d.from; renderDnd(); markDirty(); };
  $('dndTo').onchange = (e) => { d.to = e.target.value || d.to; renderDnd(); markDirty(); };
  $('dndRings').onchange = (e) => { d.holdRings = e.target.checked; markDirty(); };
  $('dndAlerts').onchange = (e) => { d.holdAlerts = e.target.checked; markDirty(); };
  $('dndPhone').onchange = (e) => { d.holdPhone = e.target.checked; markDirty(); };
  api.on('settings:dnd', (nd) => { d.until = nd.until; renderDnd(); });
  api.on('settings:dndState', () => renderDnd());
  if (!Array.isArray(d.follow)) d.follow = [];
  renderDnd();
  renderAlerts();
}

function renderDnd() {
  const d = S.dnd;
  $('dndDays').innerHTML = '';
  [1, 2, 3, 4, 5, 6, 0].forEach((n) => {
    const b = document.createElement('button');
    b.className = 'chip' + (d.days.includes(n) ? ' on' : '');
    b.textContent = DAYS[n];
    b.disabled = !d.enabled;
    b.onclick = () => {
      d.days = d.days.includes(n) ? d.days.filter((x) => x !== n) : [...d.days, n].sort();
      if (!d.days.length) d.days = [n];
      renderDnd();
      markDirty();
    };
    $('dndDays').appendChild(b);
  });
  for (const id of ['dndFrom', 'dndTo']) $(id).disabled = !d.enabled;
  renderDndFollow();
  api.invoke('settings:dndState').then((st) => {
    $('dndNow').textContent = st.quiet ? `Quiet – ${st.text}.`
      : d.enabled ? `Not quiet now. Quiet hours ${d.from}–${d.to}; pause any time from the tray menu.` : 'Not quiet now. You can pause notifications from the tray menu.';
  }).catch(() => {});
}

// Phones' Do not disturb (Home Assistant app), iPhone Focus, and speakers' Do not disturb switches.
const dndCandidates = () => entities.filter((e) =>
  /_do_not_disturb(_sensor)?(_\d+)?$/.test(e.entity_id) || (e.domain === 'binary_sensor' && /_focus(_\d+)?$/.test(e.entity_id)));

function renderDndFollow() {
  const d = S.dnd;
  const box = $('dndFollow');
  const list = dndCandidates();
  // Keep ones already chosen even if Home Assistant isn't answering right now.
  const ids = [...new Set([...list.map((e) => e.entity_id), ...d.follow])];
  box.innerHTML = '';
  for (const id of ids) {
    const e = entityMap.get(id);
    const b = document.createElement('button');
    b.className = 'chip' + (d.follow.includes(id) ? ' on' : '');
    const name = e ? e.name.replace(/\s*Do Not Disturb( sensor)?$/i, '') : id;
    const on = e && !['off', 'unavailable', 'unknown', ''].includes(e.state);
    b.textContent = name + (e && /^sensor\./.test(id) && on ? ` (now: ${e.state.replace(/_/g, ' ')})` : e && on ? ' (on now)' : '');
    b.title = id;
    b.onclick = () => {
      d.follow = d.follow.includes(id) ? d.follow.filter((x) => x !== id) : [...d.follow, id];
      renderDndFollow();
      markDirty();
    };
    box.appendChild(b);
  }
  const note = $('dndFollowNote');
  note.innerHTML = '';
  const phoneSensor = list.some((e) => e.domain === 'sensor' || e.domain === 'binary_sensor');
  if (!entities.length) note.textContent = 'Connect to Home Assistant to list them.';
  else if (!phoneSensor) note.appendChild(NEEDS.phoneDnd());
  else note.textContent = 'Phones not listed? Turn on their Do Not Disturb (Android) or Focus (iPhone) sensor in the Home Assistant app.';
}

async function loadPhones() {
  if (phoneServices) return phoneServices;
  try { phoneServices = await api.invoke('alerts:phones'); } catch { phoneServices = []; }
  return phoneServices;
}

/** The states this alert's entity can change to, for the "Changes to" menu. */
function stateChoices(e) {
  if (!e) return null;
  if (e.options && e.options.length) return e.options.map((o) => [o, o.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())]);
  const d = e.domain;
  if (['binary_sensor', 'switch', 'input_boolean', 'light', 'fan'].includes(d)) {
    const w = BINARY_WORDS[e.device_class] || ['On', 'Off'];
    return [['on', w[0]], ['off', w[1]]];
  }
  if (d === 'lock') return [['unlocked', 'Unlocked'], ['locked', 'Locked'], ['jammed', 'Jammed']];
  if (d === 'cover') return [['open', 'Open'], ['closed', 'Closed']];
  if (d === 'person' || d === 'device_tracker') return [['home', 'Home'], ['not_home', 'Away']];
  if (d === 'media_player') return [['playing', 'Playing'], ['paused', 'Paused'], ['idle', 'Idle'], ['off', 'Off']];
  if (d === 'vacuum') return [['cleaning', 'Cleaning'], ['docked', 'Docked'], ['returning', 'Returning'], ['error', 'Error']];
  return null;
}

async function renderAlerts() {
  const box = $('alertList');
  if (!box) return;
  const phones = await loadPhones();
  box.innerHTML = '';
  if (!S.alerts.length) box.innerHTML = '<div class="empty">No alerts yet – add one below.</div>';
  S.alerts.forEach((a, i) => {
    const e = entityMap.get(a.entity_id);
    const choices = stateChoices(e);
    const icon = a.when === 'up' ? UI_ICONS.parcel : /wash|dry|dish/i.test(a.name + a.entity_id) ? UI_ICONS.washer : UI_ICONS.bell;
    const card = document.createElement('div');
    card.className = 'cam-card alert-card' + (a.enabled ? '' : ' off');
    const toField = choices
      ? `<select data-k="to"><option value="">Choose…</option>${choices.map(([v, l]) => `<option value="${esc(v)}"${v === a.to ? ' selected' : ''}>${esc(l)}</option>`).join('')}${a.to && !choices.some(([v]) => v === a.to) ? `<option value="${esc(a.to)}" selected>${esc(a.to)}</option>` : ''}</select>`
      : `<input data-k="to" spellcheck="false" placeholder="${esc(e && e.state && Number.isNaN(Number(e.state)) ? e.state : 'finished')}" value="${esc(a.to)}">`;
    card.innerHTML = `
      <div class="cam-head">
        <span class="badge">${svgIcon(icon)}</span>
        <b>${esc(a.name || (e && e.name) || 'New alert')}</b>
        <span class="spacer"></span>
        <button class="btn" data-a="test" title="Send it now as a test">Test</button>
        <input type="checkbox" class="switch" data-a="enabled" title="On or off" ${a.enabled ? 'checked' : ''}>
        <button class="mini del" data-a="del" title="Remove">${svgIcon(UI_ICONS.del)}</button>
      </div>
      <label class="row"><span class="lbl">Name</span><input data-k="name" maxlength="60" placeholder="Washing machine finished" value="${esc(a.name)}"></label>
      <label class="row"><span class="lbl">Device or sensor<small>${a.when === 'up' ? 'A count – e.g. the Mail and Packages "in transit" or "delivered" sensors' : 'For an appliance, its state or programme sensor'}</small></span>
        <input data-k="entity_id" list="${a.when === 'up' ? 'parcelList' : 'alertEntityList'}" spellcheck="false" placeholder="sensor.washing_machine_status" value="${esc(a.entity_id)}"></label>
      <div class="row"><span class="lbl">Tell me when it</span>
        <div class="inline wrap">
          <select data-k="when">
            <option value="to"${a.when === 'to' ? ' selected' : ''}>changes to</option>
            <option value="up"${a.when === 'up' ? ' selected' : ''}>goes up (a count)</option>
            <option value="any"${a.when === 'any' ? ' selected' : ''}>changes at all</option>
          </select>
          ${a.when === 'to' ? toField : ''}
        </div></div>
      <label class="row"><span class="lbl">Title<small>{name} = the device's name, {state} = what it changed to</small></span><input data-k="title" maxlength="120" placeholder="{name}" value="${esc(a.title)}"></label>
      <label class="row"><span class="lbl">Message</span><input data-k="message" maxlength="300" placeholder="{name}: {state}" value="${esc(a.message)}"></label>
      <div class="row"><span class="lbl">Also send to phones<small>Through the Home Assistant app on the phone</small></span>
        <div class="phones">${phones.length ? phones.map((p) => `<button class="chip${a.phone.includes(p) ? ' on' : ''}" data-phone="${esc(p)}">${esc(p.replace(/^mobile_app_/, '').replace(/_/g, ' '))}</button>`).join('') : '<span class="note" data-nophones>None found</span>'}</div></div>
      ${a.phone.length ? `<label class="row switch-row"><span class="lbl">Send to phones even when this computer is off<small>Adds an automation to Home Assistant (named “HA Overlay – ${esc(a.name || 'alert')}”) that sends it instead. Removing the alert or turning this off removes the automation.</small></span><input type="checkbox" class="switch" data-a="always" ${a.always ? 'checked' : ''}></label>` : ''}
      <div class="row hidden" data-msgrow><span class="lbl"></span><span class="note" data-msg></span></div>`;
    const np = card.querySelector('[data-nophones]');
    if (np && entities.length) np.replaceWith(NEEDS.phones());
    card.querySelectorAll('[data-k]').forEach((el) => el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', () => {
      a[el.dataset.k] = el.value.trim();
      markDirty();
      if (el.dataset.k === 'when' || (el.dataset.k === 'entity_id' && entityMap.has(a.entity_id))) renderAlerts();
    }));
    card.querySelectorAll('[data-phone]').forEach((b) => b.addEventListener('click', () => {
      const p = b.dataset.phone;
      a.phone = a.phone.includes(p) ? a.phone.filter((x) => x !== p) : [...a.phone, p];
      if (!a.phone.length) a.always = false;
      renderAlerts();
      markDirty();
    }));
    card.querySelector('[data-a="enabled"]').addEventListener('change', (ev) => { a.enabled = ev.target.checked; card.classList.toggle('off', !a.enabled); markDirty(); });
    const always = card.querySelector('[data-a="always"]');
    if (always) always.addEventListener('change', (ev) => { a.always = ev.target.checked; markDirty(); });
    card.querySelector('[data-a="del"]').addEventListener('click', () => { S.alerts.splice(i, 1); renderAlerts(); markDirty(); });
    card.querySelector('[data-a="test"]').addEventListener('click', async () => {
      const row = card.querySelector('[data-msgrow]');
      const m = card.querySelector('[data-msg]');
      row.classList.remove('hidden');
      if (!a.entity_id || (a.when === 'to' && !a.to)) { m.className = 'note bad'; m.textContent = 'Choose the device and what it changes to first.'; return; }
      await api.invoke('alerts:test', a);
      m.className = 'note ok';
      m.textContent = a.phone.length ? 'Sent to this computer and the phones.' : 'Sent to this computer.';
    });
    box.appendChild(card);
  });
}

// --------------------------------------------------------------------------- history

let histFilter = 'all';
const histPics = new Map();

function setupHistory() {
  $('historyKeep').checked = S.historyKeep !== false;
  $('historyKeep').onchange = (e) => { S.historyKeep = e.target.checked; markDirty(); };
  const seg = $('histFilter');
  [['all', 'All'], ['ring', 'Rings'], ['alert', 'Alerts'], ['message', 'Messages']].forEach(([v, l]) => {
    const b = document.createElement('button');
    b.textContent = l;
    b.dataset.v = v;
    b.onclick = () => { histFilter = v; renderHistory(); };
    seg.appendChild(b);
  });
  $('histClear').onclick = async () => { if (await api.invoke('history:clear')) renderHistory(); };
  api.on('history:changed', () => renderHistory());
  renderHistory();
  // Opening History counts as having seen the missed rings.
  const sec = $('history');
  new IntersectionObserver((es) => { if (es.some((x) => x.isIntersecting)) api.send('history:seen'); }, { threshold: 0.2 }).observe(sec);
}

async function renderHistory() {
  const list = await api.invoke('history:list');
  [...$('histFilter').children].forEach((b) => b.classList.toggle('on', b.dataset.v === histFilter));
  const shown = list.filter((e) => histFilter === 'all' || e.kind === histFilter);
  const box = $('histList');
  box.innerHTML = '';
  $('histClear').disabled = !list.length;
  if (!shown.length) {
    box.innerHTML = `<div class="hist-empty">${list.length ? 'Nothing of this kind yet.' : 'Nothing yet. Rings, alerts and messages will appear here.'}</div>`;
    return;
  }
  const icon = { ring: UI_ICONS.doorbell, alert: UI_ICONS.bell, message: UI_ICONS.message };
  const when = (ts) => new Date(ts).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  for (const e of shown.slice(0, 300)) {
    const row = document.createElement('div');
    row.className = 'hist-item';
    row.innerHTML = `
      <div class="pic">${svgIcon(icon[e.kind] || UI_ICONS.bell)}</div>
      <div><div class="t">${esc(e.title)}${e.missed ? '<span class="tag-missed">missed</span>' : ''}</div>
        ${e.message ? `<div class="m">${esc(e.message)}</div>` : ''}
        <div class="when">${esc(when(e.ts))}</div></div>
      <button class="mini del" title="Remove">${svgIcon(UI_ICONS.del)}</button>`;
    row.querySelector('.del').onclick = async () => { await api.invoke('history:remove', e.id); };
    if (e.image) {
      const pic = row.querySelector('.pic');
      const set = (d) => { if (d) { pic.style.backgroundImage = `url("${d}")`; pic.innerHTML = ''; } };
      if (histPics.has(e.id)) set(histPics.get(e.id));
      else api.invoke('history:image', e.id).then((d) => { histPics.set(e.id, d); set(d); });
    }
    box.appendChild(row);
  }
}

// --------------------------------------------------------------------------- dashboard popup

function setupDashboard() {
  const d = S.dashboard;
  $('dashKiosk').checked = d.kiosk !== false;
  $('dashBlur').checked = !!d.closeOnBlur;
  $('dashKiosk').onchange = (e) => { d.kiosk = e.target.checked; markDirty(); };
  $('dashBlur').onchange = (e) => { d.closeOnBlur = e.target.checked; markDirty(); };
  $('dashPick').onchange = (e) => { d.url_path = e.target.value; d.view = ''; loadDashViews(); markDirty(); };
  $('dashView').onchange = (e) => { d.view = e.target.value; markDirty(); };
  $('dashTry').onclick = () => {
    if (!S.hasToken) { $('dashMsg').className = 'note bad'; $('dashMsg').textContent = 'Connect to Home Assistant first.'; return; }
    $('dashMsg').textContent = '';
    api.send('settings:dashTest', S);
  };
  loadDashboards();
}

async function loadDashboards() {
  const d = S.dashboard;
  let r = { dashboards: [] };
  try { r = await api.invoke('dash:list'); } catch {}
  const list = r.dashboards.length ? r.dashboards : [{ url_path: '', title: 'Overview (default)' }];
  if (d.url_path && !list.some((x) => x.url_path === d.url_path)) list.push({ url_path: d.url_path, title: d.url_path + ' (not found)' });
  $('dashPick').innerHTML = list.map((x) => `<option value="${esc(x.url_path)}">${esc(x.title)}</option>`).join('');
  $('dashPick').value = d.url_path || '';
  loadDashViews();
}

async function loadDashViews() {
  const d = S.dashboard;
  let views = [];
  try { views = await api.invoke('dash:views', d.url_path || ''); } catch {}
  $('dashView').innerHTML = '<option value="">The first view</option>' + views.map((v) => `<option value="${esc(v.path)}">${esc(v.title)}</option>`).join('');
  if (d.view && !views.some((v) => v.path === d.view)) $('dashView').insertAdjacentHTML('beforeend', `<option value="${esc(d.view)}">${esc(d.view)}</option>`);
  $('dashView').value = d.view || '';
}

// --------------------------------------------------------------------------- Home Assistant theme

let themeNames = null;
function setupTheme() {
  if (!S.haTheme) S.haTheme = { match: false, name: '', keepAccent: false };
  const t = S.haTheme;
  $('themeMatch').value = t.match ? 'on' : 'off';
  $('keepAccent').checked = !!t.keepAccent;
  $('themeMatch').onchange = (e) => { t.match = e.target.value === 'on'; renderTheme(); markDirty(); };
  $('themeName').onchange = (e) => { t.name = e.target.value; markDirty(); };
  $('keepAccent').onchange = (e) => { t.keepAccent = e.target.checked; renderTheme(); markDirty(); };
  api.on('settings:themeNote', ({ note, name }) => {
    $('themeNote').textContent = note ? note : (name ? `Using “${name}”.` : '');
    $('themeNoteRow').classList.toggle('hidden', !S.haTheme.match || !$('themeNote').textContent);
  });
  renderTheme();
}

async function renderTheme() {
  const t = S.haTheme;
  $('themeName').classList.toggle('hidden', !t.match);
  $('keepAccentRow').classList.toggle('hidden', !t.match);
  $('accentRow').classList.toggle('hidden', t.match && !t.keepAccent);
  $('themeNoteRow').classList.toggle('hidden', !t.match || !$('themeNote').textContent);
  if (!t.match) return;
  if (!themeNames) {
    try { themeNames = await api.invoke('theme:list'); } catch { themeNames = { names: [], current: '' }; }
  }
  const sel = $('themeName');
  const def = themeNames.current && themeNames.current !== 'default' ? themeNames.current : 'built-in';
  sel.innerHTML = `<option value="">Home Assistant's default (${esc(def)})</option>`
    + themeNames.names.map((n) => `<option value="${esc(n)}"${n === t.name ? ' selected' : ''}>${esc(n)}</option>`).join('');
  if (t.name && !themeNames.names.includes(t.name)) sel.insertAdjacentHTML('beforeend', `<option value="${esc(t.name)}" selected>${esc(t.name)} (not found)</option>`);
  if (themeNames.note) { $('themeNote').textContent = themeNames.note; $('themeNoteRow').classList.remove('hidden'); }
  if (!themeNames.names.length && !entities.length) { $('themeNote').textContent = 'Connect to Home Assistant to list its themes.'; $('themeNoteRow').classList.remove('hidden'); }
}

// --------------------------------------------------------------------------- pages of quick controls

let prevPage = '';
const previewPage = () => (S.controlPages.includes(prevPage) ? prevPage : S.controlPages[0]);

function setupPages() {
  if (!Array.isArray(S.controlPages) || !S.controlPages.length) S.controlPages = ['Home'];
  $('addPage').onclick = () => {
    if (S.controlPages.length >= 8) return;
    let n = S.controlPages.length + 1;
    while (S.controlPages.includes('Page ' + n)) n++;
    S.controlPages.push('Page ' + n);
    renderPages();
    renderControls();
    markDirty();
  };
  renderPages();
}

function renderPages() {
  const box = $('pagesBox');
  box.innerHTML = '';
  S.controlPages.forEach((p, i) => {
    const wrap = document.createElement('span');
    wrap.className = 'page-pill';
    wrap.innerHTML = `<input value="${esc(p)}" maxlength="30" aria-label="Page name" size="${Math.max(4, p.length)}">${S.controlPages.length > 1 ? `<button class="mini del" title="Remove this page (its buttons move to the first page)">${svgIcon(UI_ICONS.del)}</button>` : ''}`;
    const inp = wrap.querySelector('input');
    inp.addEventListener('change', () => {
      const name = inp.value.trim().slice(0, 30);
      if (!name || (name !== p && S.controlPages.includes(name))) { inp.value = p; return; }
      for (const c of S.controls) if ((c.page || S.controlPages[0]) === p) c.page = name;
      S.controlPages[i] = name;
      renderPages();
      renderControls();
      markDirty();
    });
    inp.addEventListener('input', () => { inp.size = Math.max(4, inp.value.length); });
    const del = wrap.querySelector('.del');
    if (del) del.onclick = () => {
      S.controlPages.splice(i, 1);
      for (const c of S.controls) if (c.page === p) c.page = S.controlPages[0];
      renderPages();
      renderControls();
      markDirty();
    };
    box.appendChild(wrap);
  });
  $('addPage').classList.toggle('hidden', S.controlPages.length >= 8);
}

// --------------------------------------------------------------------------- quick controls window

function setupControlsWindow() {
  $('controlsWindow').value = S.controlsWindow || 'together';
  $('controlsWindow').onchange = (e) => { S.controlsWindow = e.target.value; renderCtrlPos(); markDirty(); };
  $('ctrlPosReset').onclick = () => { S.controlsPlacement = { displayId: null, x: -1, y: -1 }; renderCtrlPos(); markDirty(); };
  renderCtrlPos();
}

function renderCtrlPos() {
  $('ctrlPosRow').classList.toggle('hidden', S.controlsWindow !== 'separate');
  const p = S.controlsPlacement || {};
  $('ctrlPos').textContent = p.x >= 0 ? `Where you dragged it (${p.x}, ${p.y})` : 'Next to the camera – drag its header to move it';
}

// --------------------------------------------------------------------------- media player

function setupMedia() {
  $('mediaAdd').onchange = (e) => {
    const id = e.target.value;
    if (id && !S.media.players.includes(id)) S.media.players.push(id);
    e.target.value = '';
    renderMedia();
    markDirty();
  };
  $('mediaAccentMode').value = S.media.accent === '' || S.media.accent === 'art' ? S.media.accent : 'custom';
  $('mediaAccentMode').onchange = (e) => {
    const v = e.target.value;
    S.media.accent = v === 'custom' ? (/^#/.test(S.media.accent) ? S.media.accent : S.accent) : v;
    renderMediaSwatches();
    mediaLook();
    markDirty();
  };
  $('mediaCloseOnBlur').checked = S.media.closeOnBlur !== false;
  $('mediaCloseOnBlur').onchange = (e) => { S.media.closeOnBlur = e.target.checked; markDirty(); };
  $('mediaToast').checked = !!S.media.toast;
  $('mediaToast').onchange = (e) => { S.media.toast = e.target.checked; markDirty(); };
  $('mediaCorner').onclick = () => {
    S.media.placement = { displayId: null, x: -1, y: -1 };
    renderMediaPos();
    markDirty();
  };
  $('mediaTry').onclick = () => {
    if (!S.media.players.length) { $('mediaNote').className = 'note bad'; $('mediaNote').textContent = 'Add a media player first.'; return; }
    api.send('settings:mediaTest', S);
  };
  $('mediaWallPick').onclick = async () => {
    const msg = $('mediaWallMsg');
    msg.textContent = '';
    try {
      const file = await api.invoke('media:addWallpaper');
      if (!file) return;
      S.media.wallpaper.file = file;
      S.media.wallpaper.source = 'picture';
      $('mediaWallSource').value = 'picture';
      renderMediaWall();
      mediaLook();
      markDirty();
    } catch (e) {
      msg.className = 'note bad';
      msg.textContent = cleanErr(e);
    }
  };
  $('mediaCover').value = S.media.coverLookup || 'missing';
  $('mediaCover').onchange = (e) => { S.media.coverLookup = e.target.value; mediaLook(); markDirty(); };
  $('mediaWallSource').value = S.media.wallpaper.source || 'blur';
  $('mediaWallSource').onchange = (e) => { S.media.wallpaper.source = e.target.value; renderMediaWall(); mediaLook(); markDirty(); };
  $('mediaWallDel').onclick = () => { S.media.wallpaper.file = ''; S.media.wallpaper.source = 'blur'; $('mediaWallSource').value = 'blur'; renderMediaWall(); mediaLook(); markDirty(); };
  for (const [id, key] of [['mediaWallZoom', 'zoom'], ['mediaWallOp', 'opacity']]) {
    $(id).value = S.media.wallpaper[key];
    $(id).addEventListener('input', () => { S.media.wallpaper[key] = Number($(id).value); renderMediaWall(); mediaLook(); markDirty(); });
  }
  renderMedia();
  renderMediaSwatches();
  renderMediaPos();
  renderMediaWall();
}

// Redraw an open player straight away while its look is changed here.
let lookTimer = null;
function mediaLook() {
  clearTimeout(lookTimer);
  lookTimer = setTimeout(() => api.send('settings:mediaLook', S), 40);
}

let wallThumbFile = null;
async function renderMediaWall() {
  const w = S.media.wallpaper;
  const has = !!w.file;
  const src = w.source || 'blur';
  $('mediaWallPicRow').classList.toggle('hidden', src !== 'picture');
  $('mediaWallDel').classList.toggle('hidden', !has);
  $('mediaWallPick').textContent = has ? 'Change picture…' : 'Choose picture…';
  const adjustable = src === 'art' || (src === 'picture' && has);
  $('mediaWallZoomRow').classList.toggle('hidden', src === 'blur');
  $('mediaWallOpRow').classList.toggle('hidden', src === 'blur');
  $('mediaWallZoomRow').classList.toggle('off', !adjustable);
  $('mediaWallOpRow').classList.toggle('off', !adjustable);
  $('mediaWallZoomVal').textContent = `${w.zoom}%`;
  $('mediaWallOpVal').textContent = `${w.opacity}%`;
  if (wallThumbFile !== w.file) {
    wallThumbFile = w.file;
    const data = has ? await api.invoke('media:wallpaperData', w.file) : '';
    if (wallThumbFile === w.file) $('mediaWallThumb').style.backgroundImage = data ? `url("${data}")` : 'none';
  }
}

function renderMedia() {
  const list = $('mediaList');
  list.innerHTML = '';
  $('mediaNeed').innerHTML = '';
  if (entities.length && !entities.some((e) => e.domain === 'media_player')) $('mediaNeed').appendChild(NEEDS.media());
  if (!S.media.players.length) list.innerHTML = '<div class="empty">No players yet – add one below.</div>';
  S.media.players.forEach((id, i) => {
    const e = entityMap.get(id);
    const row = document.createElement('div');
    row.className = 'ci';
    row.innerHTML = `
      <span class="ico">${svgIcon(UI_ICONS.media)}</span>
      <span class="nm" title="${esc(e ? e.name : id)}">${esc(e ? e.name : id)}</span>
      <span class="eid" title="${esc(id)}">${esc(id)}${e ? '' : (entities.length ? ' – not found' : '')}</span>
      <span class="acts">
        <button class="mini" data-a="up" title="Move up">${svgIcon(UI_ICONS.up)}</button>
        <button class="mini" data-a="down" title="Move down">${svgIcon(UI_ICONS.down)}</button>
        <button class="mini del" data-a="del" title="Remove">${svgIcon(UI_ICONS.del)}</button>
      </span>`;
    row.querySelectorAll('.mini').forEach((b) => b.addEventListener('click', () => {
      const a = b.dataset.a, L = S.media.players;
      if (a === 'del') L.splice(i, 1);
      if (a === 'up' && i > 0) [L[i - 1], L[i]] = [L[i], L[i - 1]];
      if (a === 'down' && i < L.length - 1) [L[i + 1], L[i]] = [L[i], L[i + 1]];
      renderMedia();
      markDirty();
    }));
    list.appendChild(row);
  });
  const players = entities.filter((e) => e.domain === 'media_player' && !S.media.players.includes(e.entity_id));
  $('mediaAdd').innerHTML = `<option value="">${entities.length ? (players.length ? 'Add a media player…' : 'No more media players') : 'Connect to Home Assistant to list players'}</option>` +
    players.map((e) => `<option value="${esc(e.entity_id)}">${esc(e.name)} (${esc(e.entity_id)})</option>`).join('');
  const note = $('mediaNote');
  note.className = 'note';
  note.textContent = S.media.players.length > 12 ? 'Up to 12 players.' : '';
}

function renderMediaSwatches() {
  const box = $('mediaSwatches');
  box.innerHTML = '';
  const custom = /^#/.test(S.media.accent);
  box.classList.toggle('hidden', !custom);
  if (!custom) return;
  for (const c of ACCENTS) {
    const b = document.createElement('button');
    b.className = 'sw' + (S.media.accent.toLowerCase() === c ? ' on' : '');
    b.style.background = c;
    b.title = c;
    b.onclick = () => { S.media.accent = c; renderMediaSwatches(); mediaLook(); markDirty(); };
    box.appendChild(b);
  }
  const pick = document.createElement('input');
  pick.type = 'color';
  pick.value = S.media.accent;
  pick.title = 'Custom colour';
  pick.oninput = () => { S.media.accent = pick.value; mediaLook(); markDirty(); };
  pick.onchange = () => renderMediaSwatches();
  box.appendChild(pick);
}

function renderMediaPos() {
  const p = S.media.placement || {};
  $('mediaPos').textContent = p.x < 0 ? 'Bottom-right corner' : `Where you dragged it (${p.x}, ${p.y})`;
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
    const names = { camera: 'camera overlay', both: 'camera with quick controls', controls: 'quick controls', media: 'media player', dashboard: 'dashboard popup' };
    const failed = (r.failedHotkeys || []).map((k) => names[k]);
    for (const h of Object.values(HOTKEYS)) $(h.msg).textContent = '';
    msg.className = failed.length ? 'note bad' : 'note ok';
    msg.textContent = failed.length
      ? `Saved, but the ${failed.join(', ')} shortcut${failed.length > 1 ? 's' : ''} couldn’t be registered (another app may use ${failed.length > 1 ? 'them' : 'it'}).`
      : 'Saved';
    if (r.automationProblems && r.automationProblems.length) {
      msg.className = 'note bad';
      msg.textContent = 'Saved, but Home Assistant wouldn’t take a phone alert automation: ' + r.automationProblems.join('; ');
    }
    if (!entities.length && S.hasToken) loadEntities(false);
  } catch (e) {
    msg.className = 'note bad';
    msg.textContent = 'Couldn’t save: ' + cleanErr(e);
  }
}

window.addEventListener('beforeunload', (e) => {
  if (dirty) { e.preventDefault(); e.returnValue = ''; }
});
