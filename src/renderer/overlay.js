'use strict';
/* global api, UI_ICONS, svgIcon */

const $ = (id) => document.getElementById(id);
const card = $('card'), cam = $('cam'), video = $('video'), snap = $('snap'), spinner = $('spinner');
const statusEl = $('status'), grid = $('grid'), ctrlHead = $('ctrlHead');

let gen = -1, pc = null, snapTimer = null, watchdog = null, total = 60, gotVideo = false, showingCamera = false, notices = true;
let tiles = new Map();
let controlsData = [];

$('close').innerHTML = svgIcon(UI_ICONS.close);
$('close2').innerHTML = svgIcon(UI_ICONS.close);
$('close').onclick = $('close2').onclick = () => api.send('overlay:close');
$('prev').innerHTML = svgIcon(UI_ICONS.left);
$('next').innerHTML = svgIcon(UI_ICONS.right);
$('prev').onclick = () => api.send('overlay:switchCamera', -1);
$('next').onclick = () => api.send('overlay:switchCamera', 1);
$('sound').onclick = () => {
  video.muted = !video.muted;
  updateSound();
  if (!video.muted) video.play().catch(() => {});
};
function updateSound() {
  $('sound').innerHTML = svgIcon(video.muted ? UI_ICONS.volOff : UI_ICONS.volOn);
}
// Over the card: take clicks and pause the countdown. Off it (the shadow margin): let clicks through.
card.addEventListener('mouseenter', () => { api.send('overlay:interactive', true); api.send('overlay:hover', true); });
card.addEventListener('mouseleave', () => { api.send('overlay:interactive', false); api.send('overlay:hover', false); });

// The separate quick controls window can be dragged by its header.
let draggable = false, drag = null;
ctrlHead.addEventListener('pointerdown', (e) => {
  if (!draggable || e.button !== 0 || e.target.closest('button')) return;
  drag = { x: e.screenX, y: e.screenY, moved: false };
  ctrlHead.setPointerCapture(e.pointerId);
  api.send('controls:dragStart');
});
ctrlHead.addEventListener('pointermove', (e) => {
  if (!drag) return;
  if (!drag.moved && Math.hypot(e.screenX - drag.x, e.screenY - drag.y) < 4) return;
  drag.moved = true;
  api.send('controls:drag');
});
const endDrag = () => { if (drag) { api.send('controls:dragEnd', { moved: drag.moved }); drag = null; } };
ctrlHead.addEventListener('pointerup', endDrag);
ctrlHead.addEventListener('pointercancel', endDrag);

// Drag the camera by its title bar (works on Wayland too, where windows can't be placed by the app).
const bar = document.querySelector('.cam .bar');
let camDrag = null;
bar.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || e.target.closest('button')) return;
  camDrag = { x: e.screenX, y: e.screenY, moved: false };
  bar.setPointerCapture(e.pointerId);
  api.send('overlay:dragStart');
});
bar.addEventListener('pointermove', (e) => {
  if (!camDrag) return;
  if (!camDrag.moved && Math.hypot(e.screenX - camDrag.x, e.screenY - camDrag.y) < 4) return;
  camDrag.moved = true;
  bar.classList.add('dragging');
  api.send('overlay:drag');
});
const endCamDrag = () => {
  if (!camDrag) return;
  api.send('overlay:dragEnd', { moved: camDrag.moved });
  bar.classList.remove('dragging');
  camDrag = null;
};
bar.addEventListener('pointerup', endCamDrag);
bar.addEventListener('pointercancel', endCamDrag);

const setStatus = (t) => { statusEl.textContent = t || ''; statusEl.classList.toggle('hidden', !t); };

// --------------------------------------------------------------------------- show / hide

api.on('overlay:show', (m) => {
  document.documentElement.style.setProperty('--accent', m.accent || '#4fc3f7');
  document.body.style.padding = (m.pad || 30) + 'px';
  card.className = `card frame-${m.frame || 'glow'} shadow-${m.shadow || 'strong'}`;

  showingCamera = m.showCamera;
  cam.classList.toggle('hidden', !m.showCamera);
  cam.style.height = m.camH + 'px';
  ctrlHead.classList.toggle('hidden', !(m.showControls && !m.showCamera));
  $('hint').textContent = m.hotkeyHint || '';
  $('hint').classList.toggle('hidden', !m.hotkeyHint);
  grid.classList.toggle('hidden', !m.showControls);
  grid.style.gridTemplateColumns = `repeat(${m.columns}, minmax(0, 1fr))`;
  grid.classList.toggle('wide-thermo', m.columns >= 3);
  pages = m.showControls && Array.isArray(m.pages) ? m.pages : [];
  if (!pages.includes(page)) page = pages[0] || '';
  renderTabs();
  if (m.showControls) renderControls(m.controls);

  $('countdown').classList.toggle('hidden', !(m.seconds > 0));
  total = m.seconds || 60;
  countdown(m.seconds, false);

  const multi = m.camCount > 1;
  $('prev').classList.toggle('hidden', !multi);
  $('next').classList.toggle('hidden', !multi);
  $('camPos').textContent = multi ? `${m.camPos}/${m.camCount}` : '';
  $('title').textContent = m.title || 'Camera';
  if (m.showCamera && m.restartCamera) startCamera(m);
  else if (!m.showCamera) stopCamera();

  draggable = !!m.draggable;
  ctrlHead.classList.toggle('draggable', draggable);
  if (m.chime) playChime(m.chime, m.chimeVolume);
  requestAnimationFrame(() => requestAnimationFrame(() => card.classList.add('in')));
});

api.on('overlay:hide', () => {
  card.classList.remove('in');
  stopCamera();
});

api.on('overlay:countdown', ({ remaining, paused }) => countdown(remaining, paused));
api.on('overlay:accent', (c) => document.documentElement.style.setProperty('--accent', c || '#4fc3f7'));
api.on('overlay:controls', (list) => renderControls(list));
api.on('overlay:camH', (h) => { cam.style.height = h + 'px'; });

function countdown(remaining, paused) {
  const pct = Math.max(0, Math.min(100, (remaining / total) * 100));
  $('countdown').style.width = pct + '%';
  $('countdown').style.opacity = paused ? 0.35 : 1;
}

// --------------------------------------------------------------------------- camera (WebRTC through HA)

function startCamera(m) {
  stopCamera();
  gen = m.gen;
  gotVideo = false;
  $('title').textContent = m.title || 'Front Door';
  $('time').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  video.muted = !m.audio;
  updateSound();
  video.style.visibility = 'hidden';
  notices = m.notices !== false;
  if (m.live === 'pictures') {
    // Pictures only: no live stream to wait for, and nothing to explain.
    spinner.classList.remove('hidden');
    setStatus('');
    showPictures(null);
    return;
  }
  spinner.classList.remove('hidden');
  setStatus(notices ? 'Connecting to the camera…' : '');
  watchdog = setTimeout(() => { if (!gotVideo) fallback('the live stream did not start'); }, 20000);
  connect(gen);
}

function stopCamera() {
  clearTimeout(watchdog);
  clearInterval(snapTimer);
  snapTimer = null;
  if (pc) { try { pc.close(); } catch {} pc = null; }
  video.srcObject = null;
  snap.style.display = 'none';
  snap.removeAttribute('src');
  gen = -1;
}

async function connect(myGen) {
  let cfg;
  try {
    const res = await api.invoke('webrtc:getConfig', { gen: myGen });
    if (res && res.error) throw new Error(res.error);
    cfg = res && res.config;
  } catch (e) {
    if (myGen === gen) fallback(cleanErr(e));
    return;
  }
  if (myGen !== gen) return;
  try {
    pc = new RTCPeerConnection((cfg && cfg.configuration) || {});
    if (cfg && cfg.dataChannel) pc.createDataChannel(cfg.dataChannel);
    pc.addTransceiver('audio', { direction: 'recvonly' });
    pc.addTransceiver('video', { direction: 'recvonly' });

    const stream = new MediaStream();
    video.srcObject = stream;
    pc.ontrack = (e) => { stream.addTrack(e.track); video.play().catch(() => {}); };

    const upfront = !!(cfg && cfg.getCandidatesUpfront);
    let offerSent = false;
    const queued = [];
    pc.onicecandidate = (e) => {
      if (upfront || !e.candidate) return;
      const c = e.candidate.toJSON();
      if (offerSent) api.send('webrtc:candidate', { gen: myGen, candidate: c });
      else queued.push(c);
    };
    pc.onconnectionstatechange = () => {
      if (pc && pc.connectionState === 'failed') fallback('the live stream dropped');
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    if (upfront) await waitForIce(pc, 1000);
    if (myGen !== gen) return;
    api.send('webrtc:offer', { gen: myGen, sdp: pc.localDescription.sdp });
    offerSent = true;
    queued.forEach((c) => api.send('webrtc:candidate', { gen: myGen, candidate: c }));
  } catch (e) {
    fallback(cleanErr(e));
  }
}

function waitForIce(peer, ms) {
  return new Promise((resolve) => {
    if (peer.iceGatheringState === 'complete') return resolve();
    const t = setTimeout(resolve, ms);
    peer.addEventListener('icegatheringstatechange', () => {
      if (peer.iceGatheringState === 'complete') { clearTimeout(t); resolve(); }
    });
  });
}

api.on('webrtc:event', async ({ gen: g, event: ev }) => {
  if (g !== gen || !pc || !ev) return;
  try {
    if (ev.type === 'answer') {
      await pc.setRemoteDescription({ type: 'answer', sdp: ev.answer });
    } else if (ev.type === 'candidate' && ev.candidate) {
      const c = ev.candidate;
      await pc.addIceCandidate({
        candidate: c.candidate,
        sdpMid: c.sdpMid ?? c.sdp_mid ?? null,
        sdpMLineIndex: c.sdpMLineIndex ?? c.sdp_m_line_index ?? 0,
      });
    } else if (ev.type === 'error') {
      fallback(ev.message || ev.code || 'camera error');
    }
  } catch { /* single candidates can fail harmlessly */ }
});

// Reveal the video only once it is at its real size (the first frames can be tiny).
function checkVideo() {
  if (gotVideo || gen < 0 || video.videoWidth < 320 || video.videoHeight < 240) return;
  gotVideo = true;
  clearTimeout(watchdog);
  clearInterval(snapTimer);
  snapTimer = null;
  snap.style.display = 'none';
  spinner.classList.add('hidden');
  setStatus('');
  video.style.visibility = 'visible';
  api.send('overlay:videoSize', { w: video.videoWidth, h: video.videoHeight });
}
video.addEventListener('playing', checkVideo);
video.addEventListener('resize', checkVideo);
setInterval(checkVideo, 250);

function fallback(reason) {
  if (gotVideo || gen < 0) return;
  // Home Assistant's own wording for cameras that only offer HLS is hard to read.
  if (/does not support webrtc/i.test(reason || '')) reason = "this camera doesn't offer live video to apps";
  spinner.classList.add('hidden');
  showPictures(reason);
}

/** Show the camera's latest picture, refreshed every 3 seconds. reason: why live view isn't used. */
function showPictures(reason) {
  if (gotVideo || gen < 0) return;
  clearTimeout(watchdog);
  setStatus(reason && notices ? 'Live view unavailable (' + reason + ') – showing the latest picture' : '');
  if (snapTimer) return;
  const myGen = gen;
  const grab = async () => {
    try {
      const url = await api.invoke('camera:snapshot');
      if (myGen === gen && !gotVideo) {
        snap.src = url;
        snap.style.display = 'block';
        spinner.classList.add('hidden');
      }
    } catch (e) {
      // With no picture at all there is nothing else to show, so say why even with notices off.
      if (myGen === gen && !gotVideo && snap.style.display !== 'block') {
        spinner.classList.add('hidden');
        setStatus('No picture: ' + cleanErr(e));
      }
    }
  };
  grab();
  snapTimer = setInterval(grab, 3000);
}

function cleanErr(e) {
  return String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

// --------------------------------------------------------------------------- quick controls

// Pages of tiles: tabs above the grid when there's more than one.
let pages = [];
let page = '';
function renderTabs() {
  const tabs = $('tabs');
  tabs.classList.toggle('hidden', pages.length < 2);
  tabs.innerHTML = '';
  for (const p of pages) {
    const b = document.createElement('button');
    b.className = 'tab' + (p === page ? ' on' : '');
    b.textContent = p;
    b.onclick = () => { page = p; renderTabs(); renderControls(controlsData); };
    tabs.appendChild(b);
  }
}
// Scroll over the tabs to flip pages.
$('tabs').addEventListener('wheel', (e) => {
  if (pages.length < 2) return;
  e.preventDefault();
  const i = pages.indexOf(page);
  page = pages[(i + (e.deltaY > 0 ? 1 : -1) + pages.length) % pages.length];
  renderTabs();
  renderControls(controlsData);
}, { passive: false });

function renderControls(all) {
  controlsData = all;
  const list = pages.length > 1 ? all.filter((c) => c.page === page) : all;
  const keep = new Set(list.map((c) => c.entity_id));
  for (const [id, el] of tiles) if (!keep.has(id)) { el.remove(); tiles.delete(id); }
  list.forEach((c, i) => {
    let el = tiles.get(c.entity_id);
    if (!el) {
      el = document.createElement('button');
      el.className = 'tile';
      el.innerHTML = '<div class="ic"></div><div><div class="name"></div><div class="st"></div></div><div class="lvl"></div>'
        + '<div class="adj"><span class="arrow" data-d="1" title="Warmer">+</span><span class="arrow" data-d="-1" title="Cooler">−</span></div>';
      el.querySelectorAll('.arrow').forEach((ar) => ar.addEventListener('click', (ev) => {
        ev.stopPropagation();
        nudgeTemp(c.entity_id, el, Number(ar.dataset.d));
      }));
      el.addEventListener('click', () => tap(c.entity_id, el));
      el.addEventListener('wheel', (e) => wheel(c.entity_id, el, e), { passive: false });
      tiles.set(c.entity_id, el);
    }
    if (grid.children[i] !== el) grid.insertBefore(el, grid.children[i] || null);
    paint(el, c);
  });
}

function paint(el, c) {
  const thermo = c.kind === 'climate' && c.climate && c.climate.target != null;
  el.classList.toggle('thermo', thermo);
  el.classList.toggle('heating', !!(c.climate && c.climate.heating));
  el.classList.toggle('on', c.active);
  el.classList.toggle('read', c.kind === 'read');
  el.classList.toggle('unavailable', c.unavailable);
  el.style.setProperty('--tile-color', c.color || 'var(--accent)');
  el.querySelector('.ic').innerHTML = svgIcon(c.icon);
  el.querySelector('.name').textContent = c.name;
  if (!el.classList.contains('confirm')) el.querySelector('.st').textContent = c.text;
  const lvl = el.querySelector('.lvl');
  lvl.style.width = c.domain === 'light' && c.active && c.brightness != null ? c.brightness + '%' : '0';
  el.title = `${c.name} – ${c.text}` + (c.domain === 'light' ? '\nScroll to dim or brighten' : thermo ? '\n+ / − or scroll to change the temperature' : '');
}

const confirmTimers = new Map();

async function tap(id, el) {
  const c = controlsData.find((x) => x.entity_id === id);
  if (!c || c.kind === 'read' || c.kind === 'climate' || c.unavailable) return;

  // Locks need a second tap, so a stray click can't unlock the door.
  if (c.kind === 'lock' && !el.classList.contains('confirm')) {
    el.classList.add('confirm');
    el.querySelector('.st').textContent = c.state === 'locked' ? 'Tap again to unlock' : 'Tap again to lock';
    clearTimeout(confirmTimers.get(id));
    confirmTimers.set(id, setTimeout(() => { el.classList.remove('confirm'); paint(el, c); }, 3000));
    return;
  }
  el.classList.remove('confirm');
  clearTimeout(confirmTimers.get(id));

  el.classList.add('busy');
  try {
    await api.invoke('control:action', { entity_id: id, op: 'tap' });
    if (c.kind === 'run') {
      el.classList.remove('flash');
      void el.offsetWidth;
      el.classList.add('flash');
    }
  } catch {
    el.classList.add('error');
    setTimeout(() => el.classList.remove('error'), 1500);
  } finally {
    el.classList.remove('busy');
  }
}

// Thermostat arrows: shown at once on the tile, sent after a short pause so several clicks
// become one change.
const pendingTemp = new Map();
function nudgeTemp(id, el, dir) {
  const c = controlsData.find((x) => x.entity_id === id);
  if (!c || !c.climate || c.climate.target == null || c.unavailable) return;
  const p = pendingTemp.get(id) || { target: c.climate.target, timer: null };
  const step = c.climate.step || 0.5;
  let t = Math.round((p.target + dir * step) / step) * step;
  if (typeof c.climate.min === 'number') t = Math.max(c.climate.min, t);
  if (typeof c.climate.max === 'number') t = Math.min(c.climate.max, t);
  p.target = Math.round(t * 10) / 10;
  el.querySelector('.st').textContent = `Set to ${p.target}°…`;
  clearTimeout(p.timer);
  p.timer = setTimeout(async () => {
    pendingTemp.delete(id);
    el.classList.add('busy');
    try { await api.invoke('control:action', { entity_id: id, op: 'settemp', value: p.target }); } catch {
      el.classList.add('error');
      setTimeout(() => el.classList.remove('error'), 1500);
    } finally { el.classList.remove('busy'); }
  }, 600);
  pendingTemp.set(id, p);
}

// Scroll over a light to dim/brighten it (10% steps, sent in short bursts); over a thermostat to change it.
const pendingWheel = new Map();
function wheel(id, el, e) {
  const c = controlsData.find((x) => x.entity_id === id);
  if (c && c.climate && c.climate.target != null && !c.unavailable) {
    e.preventDefault();
    nudgeTemp(id, el, e.deltaY < 0 ? 1 : -1);
    return;
  }
  if (!c || c.domain !== 'light' || c.unavailable) return;
  e.preventDefault();
  const p = pendingWheel.get(id) || { steps: 0, timer: null };
  p.steps += e.deltaY < 0 ? 1 : -1;
  clearTimeout(p.timer);
  p.timer = setTimeout(async () => {
    pendingWheel.delete(id);
    const value = Math.max(-100, Math.min(100, p.steps * 10));
    if (!value) return;
    try { await api.invoke('control:action', { entity_id: id, op: 'brightness', value }); } catch {}
  }, 180);
  pendingWheel.set(id, p);
}

// --------------------------------------------------------------------------- chime

const chimeCache = new Map();
async function playChime(id, volume) {
  try {
    if (!chimeCache.has(id)) chimeCache.set(id, await api.invoke('chime:data', { id }));
    const a = $('chime');
    a.src = chimeCache.get(id);
    a.volume = volume ?? 0.8;
    a.currentTime = 0;
    await a.play();
  } catch { /* a missing sound shouldn't stop the camera */ }
}
api.on('overlay:chime', ({ id, volume }) => { chimeCache.delete(id); playChime(id, volume); });
