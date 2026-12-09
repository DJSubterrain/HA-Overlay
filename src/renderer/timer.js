'use strict';
/* global api, UI_ICONS, svgIcon */

// Timer window: one card per timer, drawn in the chosen design, counting down on this
// computer's clock. Finished timers get an attention animation and the alert sound.

const $ = (id) => document.getElementById(id);
const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SCALE = { small: 0.8, medium: 1, large: 1.3 };

let data = { items: [], theme: 'glass', animation: 'none', pad: 44 };
const cards = new Map(); // key -> { el, sig, update }
let lastSize = '';

api.on('timer:render', (d) => render(d));
api.on('timer:alert', (a) => startAlert(a));
api.on('timer:stopAlert', () => stopAlert());

// ---------------------------------------------------------------------------- time

function secondsLeft(it, now = Date.now()) {
  if (it.status === 'active') return Math.max(0, (it.endsAt - now) / 1000);
  if (it.status === 'paused') return Math.max(0, it.remaining || 0);
  return 0;
}

function fmt(sec) {
  const s = Math.ceil(sec - 0.001);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  const p = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${p(m)}:${p(x)}` : `${p(m)}:${p(x)}`;
}

function fraction(it, sec) {
  const total = it.total || 0;
  if (it.status === 'finished') return 0;
  return total > 0 ? Math.max(0, Math.min(1, sec / total)) : 1;
}

// ---------------------------------------------------------------------------- designs
// Each design builds its face once and returns update(text, fraction, item).

const THEMES = {
  flip(face) {
    face.innerHTML = '<div class="flip-row"></div>';
    const row = face.firstChild;
    let cells = [];
    return (text) => {
      if (cells.length !== text.length || cells.some((c, i) => (c.colon) !== (text[i] === ':'))) {
        row.innerHTML = '';
        cells = [...text].map((ch) => {
          if (ch === ':') {
            const el = document.createElement('div');
            el.className = 'flip-colon';
            el.innerHTML = '<i></i><i></i>';
            row.appendChild(el);
            return { colon: true };
          }
          const el = document.createElement('div');
          el.className = 'flip';
          el.innerHTML = '<div class="half top"><span></span></div><div class="half bot"><span></span></div>' +
            '<div class="half leaf-top"><span></span></div><div class="half leaf-bot"><span></span></div>';
          row.appendChild(el);
          const q = (s) => el.querySelector(s + ' span');
          const c = { el, top: q('.top'), bot: q('.bot'), lt: q('.leaf-top'), lb: q('.leaf-bot'), v: ch, t: null };
          c.top.textContent = c.bot.textContent = ch;
          return c;
        });
        return;
      }
      [...text].forEach((ch, i) => {
        const c = cells[i];
        if (c.colon || c.v === ch) return;
        const old = c.v;
        c.v = ch;
        c.top.textContent = ch;
        c.bot.textContent = old;
        c.lt.textContent = old;
        c.lb.textContent = ch;
        c.el.classList.remove('go');
        void c.el.offsetWidth; // restart the animation
        c.el.classList.add('go');
        clearTimeout(c.t);
        c.t = setTimeout(() => { c.bot.textContent = c.v; c.el.classList.remove('go'); }, 620);
      });
    };
  },

  glass(face) {
    face.innerHTML = '<div class="gl-time"></div><div class="gl-bar"><i></i></div>';
    const t = face.querySelector('.gl-time');
    const bar = face.querySelector('.gl-bar i');
    return (text, frac) => {
      t.textContent = text;
      bar.style.width = (frac * 100).toFixed(1) + '%';
    };
  },

  led(face) {
    face.innerHTML = '<svg class="led-svg"></svg>';
    const svg = face.firstChild;
    let layout = '';
    let digits = [];
    return (text) => {
      const shape = text.replace(/\d/g, '8');
      if (shape !== layout) {
        layout = shape;
        digits = buildLed(svg, text);
      }
      let d = 0;
      for (const ch of text) {
        if (ch === ':') continue;
        const on = SEG[ch] || '';
        for (const [k, el] of Object.entries(digits[d])) el.classList.toggle('on', on.includes(k));
        d++;
      }
    };
  },

  nixie(face) {
    face.innerHTML = '<div class="nx-row"></div>';
    const row = face.firstChild;
    let layout = '';
    let spans = [];
    return (text) => {
      const shape = text.replace(/\d/g, '8');
      if (shape !== layout) {
        layout = shape;
        row.innerHTML = [...text].map((ch) => (ch === ':'
          ? '<div class="nx-colon"><i></i><i></i></div>'
          : '<div class="nx"><span class="nx-ghost">8</span><span class="nx-d"></span><span class="nx-mesh"></span></div>')).join('');
        spans = [...row.querySelectorAll('.nx-d')];
      }
      let d = 0;
      for (const ch of text) if (ch !== ':') spans[d++].textContent = ch;
    };
  },

  ring(face) {
    const R = 52, C = 2 * Math.PI * R;
    face.innerHTML = `<svg viewBox="0 0 120 120" class="ring-svg">
      <circle cx="60" cy="60" r="${R}" class="ring-track"/>
      <circle cx="60" cy="60" r="${R}" class="ring-prog" stroke-dasharray="${C}" transform="rotate(-90 60 60)"/>
      <text x="60" y="66" class="ring-text"></text></svg>`;
    const prog = face.querySelector('.ring-prog');
    const txt = face.querySelector('.ring-text');
    return (text, frac) => {
      prog.style.strokeDashoffset = (C * (1 - frac)).toFixed(2);
      txt.textContent = text;
      txt.classList.toggle('long', text.length > 5);
    };
  },

  dial(face) {
    let ticks = '';
    for (let i = 0; i < 60; i++) {
      const a = (i / 60) * 2 * Math.PI;
      const r1 = i % 5 ? 47 : 43;
      ticks += `<line x1="${60 + Math.sin(a) * r1}" y1="${60 - Math.cos(a) * r1}" x2="${60 + Math.sin(a) * 50}" y2="${60 - Math.cos(a) * 50}" class="${i % 5 ? 't' : 't5'}"/>`;
    }
    face.innerHTML = `<svg viewBox="0 0 120 120" class="dial-svg">
      <circle cx="60" cy="60" r="54" class="dial-face"/>
      <path class="dial-wedge"/>${ticks}
      <line x1="60" y1="60" x2="60" y2="16" class="dial-hand"/>
      <circle cx="60" cy="60" r="5" class="dial-cap"/></svg><div class="dial-time"></div>`;
    const wedge = face.querySelector('.dial-wedge');
    const hand = face.querySelector('.dial-hand');
    const t = face.querySelector('.dial-time');
    return (text, frac) => {
      const ang = frac * 360;
      wedge.setAttribute('d', arcPath(60, 60, 41, ang));
      hand.setAttribute('transform', `rotate(${ang.toFixed(2)} 60 60)`);
      t.textContent = text;
    };
  },
};

function arcPath(cx, cy, r, deg) {
  if (deg <= 0.01) return '';
  if (deg >= 359.99) return `M${cx},${cy - r}A${r},${r} 0 1,1 ${cx - 0.01},${cy - r}Z`;
  const a = (deg * Math.PI) / 180;
  const x = cx + Math.sin(a) * r, y = cy - Math.cos(a) * r;
  return `M${cx},${cy}L${cx},${cy - r}A${r},${r} 0 ${deg > 180 ? 1 : 0},1 ${x.toFixed(2)},${y.toFixed(2)}Z`;
}

// Seven-segment digits: which segments light for each number.
const SEG = { 0: 'abcdef', 1: 'bc', 2: 'abged', 3: 'abgcd', 4: 'fgbc', 5: 'afgcd', 6: 'afgedc', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg' };

function buildLed(svg, text) {
  const W = 22, H = 38, GAP = 6, COLON = 10, T = 3.4;
  const hseg = (x1, x2, y) => `${x1},${y} ${x1 + T / 2},${y - T / 2} ${x2 - T / 2},${y - T / 2} ${x2},${y} ${x2 - T / 2},${y + T / 2} ${x1 + T / 2},${y + T / 2}`;
  const vseg = (x, y1, y2) => `${x},${y1} ${x + T / 2},${y1 + T / 2} ${x + T / 2},${y2 - T / 2} ${x},${y2} ${x - T / 2},${y2 - T / 2} ${x - T / 2},${y1 + T / 2}`;
  const P = {
    a: hseg(4, W - 4, 2.5), g: hseg(4, W - 4, H / 2), d: hseg(4, W - 4, H - 2.5),
    f: vseg(2.5, 4, H / 2 - 1), b: vseg(W - 2.5, 4, H / 2 - 1),
    e: vseg(2.5, H / 2 + 1, H - 4), c: vseg(W - 2.5, H / 2 + 1, H - 4),
  };
  let x = 2, html = '';
  const digits = [];
  for (const ch of text) {
    if (ch === ':') {
      html += `<circle cx="${x + COLON / 2 - 1}" cy="${H * 0.33}" r="2.2" class="led-dot"/><circle cx="${x + COLON / 2 - 3}" cy="${H * 0.7}" r="2.2" class="led-dot"/>`;
      x += COLON;
      continue;
    }
    html += `<g transform="translate(${x},2) skewX(-7)" data-d="${digits.length}">` +
      Object.entries(P).map(([k, pts]) => `<polygon points="${pts}" data-s="${k}" class="seg"/>`).join('') + '</g>';
    digits.push(null);
    x += W + GAP;
  }
  svg.setAttribute('viewBox', `0 0 ${x - GAP + 4} ${H + 4}`);
  svg.innerHTML = html;
  return digits.map((_, i) => {
    const g = svg.querySelector(`[data-d="${i}"]`);
    const map = {};
    g.querySelectorAll('.seg').forEach((s) => { map[s.dataset.s] = s; });
    return map;
  });
}

// ---------------------------------------------------------------------------- cards

function cardSig(it) {
  return [data.theme, it.status === 'finished' ? 'done' : 'run', data.animation].join('|');
}

function buildCard(it) {
  const el = document.createElement('div');
  el.dataset.key = it.key;
  const done = it.status === 'finished';
  el.className = `tcard theme-${data.theme}` + (done ? ` done anim-${data.animation}` : '');
  const name = it.name || 'Timer';
  el.innerHTML = `
    ${done && data.animation === 'wave' ? '<canvas class="wave"></canvas>' : ''}
    ${done && data.animation === 'ripples' ? '<div class="ripples"><i></i><i></i><i></i></div>' : ''}
    <div class="thead" title="Drag to move">
      <span class="tic">${svgIcon(UI_ICONS.timer)}</span>
      <span class="tname">${esc(name)}</span>
      <span class="tdev">${esc(it.device || '')}</span>
    </div>
    <div class="tface"></div>
    <div class="tfoot">${done
      ? `<span class="tup">Time’s up</span><button class="tbtn dismiss" data-op="dismiss">Dismiss</button>`
      : `<button class="tbtn icon" data-op="toggle" title="Pause"></button>
         <button class="tbtn" data-op="add" title="Add a minute">+1 min</button>
         <span class="spacer"></span>
         <button class="tbtn icon cancel" data-op="cancel" title="Cancel timer">${svgIcon(UI_ICONS.close)}</button>`}
    </div>`;
  el.querySelectorAll('[data-op]').forEach((b) => b.addEventListener('click', () => {
    const cur = data.items.find((x) => x.key === it.key) || it;
    let op = b.dataset.op;
    if (op === 'toggle') op = cur.status === 'paused' ? 'resume' : 'pause';
    api.send('timer:action', { key: it.key, op });
  }));
  const update = THEMES[data.theme] ? THEMES[data.theme](el.querySelector('.tface')) : THEMES.glass(el.querySelector('.tface'));
  return { el, sig: cardSig(it), update };
}

function render(d) {
  data = d;
  const root = document.documentElement;
  root.style.setProperty('--accent', d.accent || '#4fc3f7');
  root.style.setProperty('--pad', (d.pad || 44) + 'px');
  root.style.setProperty('--s', SCALE[d.size] || 1);
  // A chosen number colour overrides each design's own.
  if (d.digitColor) root.style.setProperty('--digit', d.digitColor);
  else root.style.removeProperty('--digit');
  document.body.classList.toggle('has-digit', !!d.digitColor);

  const stack = $('stack');
  const keep = new Set();
  for (const it of d.items) {
    keep.add(it.key);
    let c = cards.get(it.key);
    if (!c || c.sig !== cardSig(it)) {
      if (c) c.el.remove();
      c = buildCard(it);
      cards.set(it.key, c);
    }
    stack.appendChild(c.el); // keeps the order
    c.el.classList.toggle('paused', it.status === 'paused');
    const btn = c.el.querySelector('[data-op="toggle"]');
    if (btn) {
      btn.innerHTML = svgIcon(it.status === 'paused' ? UI_ICONS.play : UI_ICONS.pause);
      btn.title = it.status === 'paused' ? 'Resume' : 'Pause';
    }
  }
  for (const [k, c] of cards) {
    if (!keep.has(k)) { c.el.remove(); cards.delete(k); }
  }
  tick();
  requestAnimationFrame(reportSize);
  syncFx();
}

function reportSize() {
  const stage = $('stage');
  const w = Math.ceil(stage.scrollWidth), h = Math.ceil(stage.scrollHeight);
  const sig = w + 'x' + h;
  if (sig === lastSize || !data.items.length) return;
  lastSize = sig;
  api.send('timer:size', { w, h });
}
new ResizeObserver(() => requestAnimationFrame(reportSize)).observe($('stack'));

function tick() {
  const now = Date.now();
  for (const it of data.items) {
    const c = cards.get(it.key);
    if (!c) continue;
    const sec = secondsLeft(it, now);
    c.update(fmt(sec), fraction(it, sec), it);
    c.el.classList.toggle('last10', it.status === 'active' && sec <= 10);
  }
}
setInterval(tick, 200);

// Clicks pass through the see-through margin to whatever is behind; the cards take them.
let interactive = false;
document.addEventListener('mousemove', (e) => {
  if (drag) return; // the window follows the pointer while dragging
  const over = !!(document.elementFromPoint(e.clientX, e.clientY) || { closest: () => null }).closest('.tcard');
  if (over !== interactive) {
    interactive = over;
    api.send('timer:interactive', over);
  }
});
document.addEventListener('mouseleave', () => {
  if (drag) return;
  if (interactive) { interactive = false; api.send('timer:interactive', false); }
});

// Drag a card (anywhere but its buttons) to move the timers. Main moves the window with the
// pointer and remembers where it ends up. A small wobble still counts as a click.
let drag = null;
document.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  const card = e.target.closest('.tcard');
  if (!card || e.target.closest('button, a, input, select')) return;
  drag = { x: e.screenX, y: e.screenY, moved: false, card };
  card.setPointerCapture(e.pointerId);
  api.send('timer:dragStart'); // main notes where the pointer and window are now
});
document.addEventListener('pointermove', (e) => {
  if (!drag) return;
  if (!drag.moved) {
    if (Math.hypot(e.screenX - drag.x, e.screenY - drag.y) < 4) return;
    drag.moved = true;
    document.body.classList.add('dragging');
  }
  api.send('timer:drag');
});
function endDrag() {
  if (!drag) return;
  api.send('timer:dragEnd', { moved: drag.moved });
  drag = null;
  document.body.classList.remove('dragging');
}
document.addEventListener('pointerup', endDrag);
document.addEventListener('pointercancel', endDrag);
document.addEventListener('lostpointercapture', endDrag, true);

// ---------------------------------------------------------------------------- alert sound

let audio = null;
let alertStop = null;

async function startAlert({ id, volume, repeat }) {
  try {
    const url = await api.invoke('chime:data', { id });
    stopAlert();
    audio = new Audio(url);
    audio.volume = Math.max(0, Math.min(1, volume ?? 0.8));
    audio.loop = !!repeat;
    await audio.play();
    // Ring for two minutes at most.
    if (repeat) alertStop = setTimeout(stopAlert, 120000);
  } catch { /* no sound device */ }
}

function stopAlert() {
  clearTimeout(alertStop);
  alertStop = null;
  if (audio) { audio.pause(); audio = null; }
}

// ---------------------------------------------------------------------------- animations
// Pulse, shake, rainbow and ripples are CSS; fireworks and the liquid wave are drawn here.

const fx = $('fx');
const ctx = fx.getContext('2d');
let raf = null;
let sparks = [];
let lastBurst = 0;
let t0 = performance.now();

function syncFx() {
  const need = data.items.some((x) => x.status === 'finished') && (data.animation === 'fireworks' || data.animation === 'wave');
  if (need && !raf) { t0 = performance.now(); raf = requestAnimationFrame(frame); }
  if (!need && raf) {
    cancelAnimationFrame(raf);
    raf = null;
    sparks = [];
    ctx.clearRect(0, 0, fx.width, fx.height);
  }
}

function accentRGB() {
  const h = (data.accent || '#4fc3f7').replace('#', '');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}

function frame(now) {
  raf = requestAnimationFrame(frame);
  const dpr = window.devicePixelRatio || 1;
  const W = window.innerWidth, H = window.innerHeight;
  if (fx.width !== Math.round(W * dpr) || fx.height !== Math.round(H * dpr)) {
    fx.width = Math.round(W * dpr);
    fx.height = Math.round(H * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  if (data.animation === 'fireworks') fireworks(now, W, H);
  if (data.animation === 'wave') waves(now);
}

function fireworks(now, W, H) {
  const done = [...document.querySelectorAll('.tcard.done')];
  if (!done.length) return;
  if (now - lastBurst > 420) {
    lastBurst = now;
    const r = done[Math.floor(Math.random() * done.length)].getBoundingClientRect();
    const x = r.left + Math.random() * r.width;
    const y = r.top + Math.random() * r.height * 0.8;
    const palette = [`rgb(${accentRGB().join(',')})`, '#ffd166', '#ef476f', '#06d6a0', '#7c8cff', '#ffffff'];
    const col = palette[Math.floor(Math.random() * palette.length)];
    const n = 46;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + Math.random() * 0.2;
      const sp = 1.4 + Math.random() * 2.6;
      sparks.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 1, col, size: 1.4 + Math.random() * 1.6 });
    }
  }
  ctx.globalCompositeOperation = 'lighter';
  sparks = sparks.filter((p) => p.life > 0);
  for (const p of sparks) {
    p.vx *= 0.985;
    p.vy = p.vy * 0.985 + 0.045;
    p.x += p.vx;
    p.y += p.vy;
    p.life -= 0.016;
    ctx.globalAlpha = Math.max(0, p.life);
    ctx.fillStyle = p.col;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
}

// A liquid that sloshes inside each finished card, like a battery-level wave.
function waves(now) {
  const t = (now - t0) / 1000;
  const [r, g, b] = accentRGB();
  document.querySelectorAll('.tcard.done canvas.wave').forEach((cv) => {
    const dpr = window.devicePixelRatio || 1;
    const w = cv.clientWidth, h = cv.clientHeight;
    if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    const c = cv.getContext('2d');
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, w, h);
    const level = h * (0.42 + 0.08 * Math.sin(t * 1.3)); // gently rises and falls
    const layer = (amp, len, speed, alpha, phase) => {
      c.beginPath();
      c.moveTo(0, h);
      for (let x = 0; x <= w; x += 4) {
        c.lineTo(x, level + Math.sin((x / len) * Math.PI * 2 + t * speed + phase) * amp);
      }
      c.lineTo(w, h);
      c.closePath();
      const grad = c.createLinearGradient(0, level - amp, 0, h);
      grad.addColorStop(0, `rgba(${r},${g},${b},${alpha})`);
      grad.addColorStop(1, `rgba(${r},${g},${b},${alpha * 0.45})`);
      c.fillStyle = grad;
      c.fill();
    };
    layer(7, w * 0.9, 2.2, 0.32, 0);
    layer(5, w * 0.6, -3.1, 0.42, 1.7);
  });
}
