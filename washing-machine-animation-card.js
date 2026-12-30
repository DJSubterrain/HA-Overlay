// Washing Machine Animation Card for Home Assistant. One file, no libraries.
//
//   type: custom:washing-machine-animation-card
//   entity: sensor.my_washer_stage     # shows the stage it reads from this entity's state
//   name: Washing machine              # optional
//   color: "#ffffff"                   # optional, any CSS colour; the default is the theme's text colour
//   size: 140                          # optional, in pixels
//   states:                            # optional, for states the card doesn't recognise by itself
//     main_cycle: wash                 #   wash, rinse, spin, dry or off
//     anti_crease: dry
//
// Without an entity, set "stage: wash" (or rinse, spin, dry) to always show that one, or "stage: demo" to show all in turn.
(() => {
  const TAU = Math.PI * 2, R = 5.6, CX = 12, CY = 14.2;
  const frac = (x) => x - Math.floor(x), clamp = (x) => Math.max(0, Math.min(1, x)), ease = (x) => { x = clamp(x); return x * x * (3 - 2 * x); };
  const BLUES = ["#2b9df4", "#8ad4ff", "#c4ecff"];
  const arc = (cx, cy, r, a0, a1, n = 14) => Array.from({ length: n + 1 }, (_, i) => { const a = (a0 + ((a1 - a0) * i) / n) * Math.PI / 180; return [cx + r * Math.cos(a), cy + r * Math.sin(a)]; });
  // The wind cloud, in its own 24-unit box around 0,0.
  const CLOUD = [[-8.5, -3.2], [-6.8, -3.2], ...arc(-3.9, -4.6, 3, 160, 262), ...arc(.4, -6, 3.6, 205, 340), ...arc(5.6, -4.2, 2.7, 250, 385)];
  const WIND = [
    [[-10.5, -.6], [2.6, -.6], ...arc(2.6, -2.7, 2.1, 90, -150)],
    [[-7.5, 2.2], [7.6, 2.2], ...arc(7.6, -.2, 2.4, 90, -150)],
    [[-10, 5], [2.4, 5], ...arc(2.4, 7.1, 2.1, -90, 150)],
  ];
  const DOTS = [[8.6, -7.6, 0], [-5.4, 7.4, 1], [8.4, 5.6, 0], [11, 3.2, 1]];
  const drumAngle = (t) => { const p = t % 8; return (p < 4 ? ease(p / 3.4) : 1 - ease((p - 4) / 3.4)) * 1.5 * TAU; };

  class Scene {
    constructor(ctx) { this.c = ctx; this.a = 1; }
    poly(pts, close) { const c = this.c; c.beginPath(); pts.forEach((p, i) => (i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1]))); if (close) c.closePath(); }
    line(pts, col, w, a) { const c = this.c; c.globalAlpha = this.a * a; c.strokeStyle = col; c.lineWidth = w; c.lineCap = c.lineJoin = "round"; this.poly(pts); c.stroke(); }
    dot(x, y, r, col, a) { const c = this.c; c.globalAlpha = this.a * a; c.fillStyle = col; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill(); }
    ring(x, y, r, col, w, a) { const c = this.c; c.globalAlpha = this.a * a; c.strokeStyle = col; c.lineWidth = w; c.beginPath(); c.arc(x, y, r, 0, TAU); c.stroke(); }
    /** The water line at x: rocked by th (radians) about the middle of the drum, d below it when level, with ripples. */
    level(x, d, th, amp, ph, t) { return (d + Math.sin(th) * x) / Math.cos(th) + amp * Math.sin(x * 1.1 + t * 4 + ph) + amp * .5 * Math.sin(x * 1.9 - t * 2.7 + ph); }
    water(d, th, amp, ph, t, col, a, edge) {
      const top = [], low = [], rim = [];
      for (let i = 0; i <= 48; i++) {
        const q = -Math.cos((Math.PI * i) / 48), x = q * R, h = R * Math.sqrt(Math.max(0, 1 - q * q)), y = this.level(x, d, th, amp, ph, t);
        if (y >= h) continue;
        top.push([x, Math.max(y, -h)]); low.push([x, h]);
        if (y > -h) rim.push([x, y]);
      }
      if (top.length < 3) return;
      const c = this.c; c.globalAlpha = this.a * a; c.fillStyle = col; this.poly(top.concat(low.reverse()), true); c.fill();
      if (edge && rim.length > 1) this.line(rim, "#e4f6ff", .34, edge);
    }
    drum(an, ink) { for (let k = 0; k < 9; k++) this.dot(4.75 * Math.cos(an + (k * TAU) / 9), 4.75 * Math.sin(an + (k * TAU) / 9), .28, ink, .4); }
    bubbles(y0, t, n) {
      for (let k = 0; k < n; k++) {
        const p = frac(t * (.32 + .05 * k) + k * .37), x = -2.9 + 1.45 * k + .35 * Math.sin(t * 2 + k);
        this.ring(x, 4.2 + (y0 - 4.2) * p, .3 + .1 * (k % 3), "#ffffff", .22, .85 * Math.sin(Math.PI * p));
      }
    }
    /** Water sloshing from side to side: it rides up one wall, splashes, and swings back. */
    slosh(t, T, A, d, front, back) {
      const w = (TAU * t) / T, th = A * Math.sin(w), rush = Math.abs(Math.cos(w));
      this.water(d - .5, A * 1.05 * Math.sin(w - .55), .3 + .15 * rush, 2, t, back, .7);
      this.water(d, th, .2 + .25 * rush, 0, t, front, .85, .9);
      // Splashes, thrown off the wall each time the water reaches the top of its swing.
      const half = T / 2, p = frac(t / half - .5) * half, side = Math.floor(t / half - .5) % 2 ? 1 : -1;
      if (A > .3) for (let k = 0; k < 6; k++) {
        const q = p + .25 - k * .05;
        if (q < 0 || q > 1.1) continue;
        const x = side * (4.5 - (1.6 + 1.05 * k) * q), y = -1.6 - (3.4 + .55 * (k % 3)) * q + 6.2 * q * q;
        if (Math.hypot(x, y) < 5.1 && y < this.level(x, d, th, .2, 0, t)) this.dot(x, y, .42 - .05 * (k % 3), "#8ad4ff", clamp((1.1 - q) * 4));
      }
    }
    wash(t, ink) {
      this.drum(.9 * Math.sin((TAU * t) / 3), ink);
      this.slosh(t, 3, .56, .9, "#2b9df4", "#8ad4ff");
      this.bubbles(1.6, t, 5);
    }
    rinse(t, ink) {
      // Drain, fresh water sprayed in, then a gentle rock.
      const u = t % 10, full = .7, d = u < 2 ? full + 5.6 * ease(u / 2) : u < 3.2 ? 6.3 : u < 6.4 ? 6.3 - 5.6 * ease((u - 3.2) / 3.2) : full;
      const spray = clamp((u - 2.6) / .4) * clamp((6.2 - u) / .4), th = .26 * Math.sin((TAU * t) / 2.5) * clamp((6.2 - d) / 2);
      this.drum(drumAngle(t), ink); this.water(d - .4, -th * .8, .3, 2, t, "#c4ecff", .65);
      if (spray > 0) for (let k = 0; k < 7; k++) {
        const x = -3.6 + 1.2 * k, h = Math.sqrt(R * R - x * x), end = Math.min(d, h) - .3, y = -h + .3 + (end + h - .3) * frac(t * 1.7 + k * .381);
        this.line([[x, Math.max(-h + .2, y - 1.1)], [x, y]], "#bfe9ff", .45, spray);
      }
      this.water(d, th, .28, 0, t, "#5cc8ff", .75, .9);
      if (u > 5.8 || u < .6) this.bubbles(1.2, t, 4);
    }
    spin(t, ink) {
      BLUES.forEach((col, k) => { const a = t * 540 + k * 120; this.line(arc(0, 0, 4.3, a, a + 70), col, 1.7, .9); this.line(arc(0, 0, 4.3, a - 34, a), col, 1.5, .35); });
      [[2.7, 760, 2], [1.4, 980, 2]].forEach(([r, v, n]) => { for (let k = 0; k < n; k++) { const a = t * v + (k * 360) / n; this.line(arc(0, 0, r, a, a + 95), ink, .45, .75); this.line(arc(0, 0, r, a - 50, a), ink, .4, .25); } });
      for (let k = 0; k < 9; k++) { const p = frac(t * 1.9 + k * .37), a = k * 2.4 + t * 4 + p * 1.2, r = 1.8 + 3.6 * p; this.dot(r * Math.cos(a), r * Math.sin(a), .34, "#6fcbff", 1 - p * .7); }
    }
    dry(t, ink) {
      const s = .345 * (1 + .04 * Math.sin(t * 2.2)), x = -.3 + .95 * Math.sin(t * .9), y = .25 + .8 * Math.sin(t * 1.7), at = (p, dx = 0) => [x + s * (p[0] + dx), y + s * p[1]];
      this.line(CLOUD.map((p) => at(p)), ink, .5, 1);
      WIND.forEach((w, k) => {
        const dx = .7 * Math.sin(t * 2.6 + k * 1.3), n = w.length;
        // Even steps along the line, with a gust running down it.
        const pts = []; const m = 30, L = [0]; for (let i = 1; i < n; i++) L.push(L[i - 1] + Math.hypot(w[i][0] - w[i - 1][0], w[i][1] - w[i - 1][1]));
        for (let i = 0; i <= m; i++) { const d = (L[n - 1] * i) / m; let j = 1; while (j < n - 1 && L[j] < d) j++; const f = (d - L[j - 1]) / (L[j] - L[j - 1]); pts.push(at([w[j - 1][0] + f * (w[j][0] - w[j - 1][0]), w[j - 1][1] + f * (w[j][1] - w[j - 1][1])], dx)); }
        this.line(pts, ink, .5, .4);
        const g = frac(t * .55 + k * .33) * 1.6 - .3, a = Math.round(clamp(g - .3) * m), b = Math.round(clamp(g + .3) * m);
        if (b > a) this.line(pts.slice(a, b + 1), ink, .56, 1);
      });
      DOTS.forEach(([a, b, fill], k) => { const p = at([a + .8 * Math.sin(t * 2 + k * 2), b + .6 * Math.cos(t * 1.6 + k)]); fill ? this.dot(p[0], p[1], .32, ink, 1) : this.ring(p[0], p[1], .4, ink, .32, 1); });
    }
    /** mix: how strongly each of wash, rinse, spin and dry shows (they cross-fade). */
    draw(mix, t, ink) {
      const c = this.c, shake = mix[2] * .12, m = (ink.match(/[\d.]+/g) || [255, 255, 255]).map(Number);
      const glass = m[0] * .3 + m[1] * .59 + m[2] * .11 > 128 ? .42 : .8, inside = "#ffffff";
      c.save(); c.translate(shake * Math.sin(t * 47), shake * Math.sin(t * 61));
      c.globalAlpha = 1; c.strokeStyle = c.fillStyle = ink; c.lineWidth = 1.4;
      c.beginPath(); c.roundRect(2.2, 1.4, 19.6, 21.2, 3); c.stroke();
      this.a = 1; this.dot(5.9, 4.5, 1, ink, 1); this.dot(9.1, 4.5, 1, ink, 1); c.globalAlpha = 1; c.beginPath(); c.roundRect(14, 3.85, 5, 1.3, .5); c.fill();
      c.translate(CX, CY);
      this.dot(0, 0, 5.8, "#0a1a33", glass * Math.max(...mix)); // dark glass, so the water shows on any background
      ["wash", "rinse", "spin", "dry"].forEach((k, i) => { if (mix[i] > .01) { this.a = mix[i]; this[k](t, inside); } });
      // A glint on the glass.
      this.a = Math.max(...mix); this.line(arc(0, 0, 4.7, 200, 246), inside, .5, .55); this.line(arc(0, 0, 4.7, 256, 259), inside, .5, .55);
      this.a = 1; this.ring(0, 0, 6.3, ink, 1.4, 1); c.restore();
    }
  }

  const STAGES = ["wash", "rinse", "spin", "dry"], LABELS = ["Washing", "Rinsing", "Spinning", "Drying"];
  /** Which stage a state means: the user's own list first, then words such as "Rinse hold" or "tumble_drying". -1 is none. */
  const stageOf = (state, own) => {
    const s = String(state == null ? "" : state).trim().toLowerCase();
    for (const [k, v] of Object.entries(own || {})) if (k.trim().toLowerCase() === s) return STAGES.indexOf(String(v).toLowerCase());
    if (/rins/.test(s)) return 1;
    if (/spin|extract/.test(s)) return 2;
    if (/dry(?!er)|dried/.test(s)) return 3;
    if (/wash(?!er|ing machine)|soak/.test(s)) return 0;
    return -1;
  };

  class WashingMachineAnimationCard extends HTMLElement {
    setConfig(config) {
      if (!config.entity && !config.stage) throw new Error("Set an entity, or a stage (wash, rinse, spin, dry or demo)");
      if (config.stage && !config.entity && ![...STAGES, "demo"].includes(config.stage)) throw new Error("stage must be wash, rinse, spin, dry or demo");
      this._config = config;
      if (!this.shadowRoot) {
        this.attachShadow({ mode: "open" }).innerHTML = `<style>
          :host { display: block; height: 100%; }
          ha-card { height: 100%; box-sizing: border-box; padding: 16px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; color: var(--primary-text-color); overflow: hidden; }
          ha-card.tap { cursor: pointer; }
          canvas { max-width: 100%; aspect-ratio: 1; flex: none; }
          .name { font-weight: 500; font-size: 15px; line-height: 20px; }
          .state { font-size: 13px; line-height: 18px; color: var(--secondary-text-color); }
          .name:empty, .state:empty { display: none; }
        </style><ha-card><canvas aria-hidden="true"></canvas><div class="name"></div><div class="state"></div></ha-card>`;
        this._canvas = this.shadowRoot.querySelector("canvas");
        this._card = this.shadowRoot.querySelector("ha-card");
        this._card.addEventListener("click", () => {
          if (this._config.entity) this.dispatchEvent(new CustomEvent("hass-more-info", { bubbles: true, composed: true, detail: { entityId: this._config.entity } }));
        });
        this._mix = [0, 0, 0, 0]; this._t = 0;
      }
      this._canvas.style.width = `${Number(config.size) || 140}px`;
      this._canvas.style.color = config.color || "";
      this._card.classList.toggle("tap", !!config.entity);
      this._update();
    }
    set hass(hass) {
      const e = this._config && this._config.entity, old = this._hass;
      this._hass = hass;
      if (!old || (e && old.states[e] !== hass.states[e])) this._update();
    }
    _update() {
      const c = this._config, put = (q, v) => { this.shadowRoot.querySelector(q).textContent = v; };
      if (!c || !this.shadowRoot) return;
      if (!c.entity) { this._want = STAGES.indexOf(c.stage); put(".name", c.name || ""); put(".state", ""); return; }
      const s = this._hass && this._hass.states[c.entity];
      this._want = s ? stageOf(s.state, c.states) : -1;
      put(".name", c.name == null ? (s && s.attributes.friendly_name) || "" : c.name);
      put(".state", !this._hass ? "" : !s ? `Entity not found: ${c.entity}` : this._want >= 0 ? LABELS[this._want] : this._hass.formatEntityState ? this._hass.formatEntityState(s) : s.state);
    }
    /** Up to 30 frames a second, only while the card is on screen, and none at all once an idle machine has faded out. */
    connectedCallback() {
      if (this._seen) return;
      let last = 0;
      const tick = (now) => {
        this._frame = this._visible ? requestAnimationFrame(tick) : 0;
        if (now - last < 32 || !this._canvas) return;
        const dt = Math.min(.1, (now - last) / 1000); last = now;
        const demo = this._config.stage === "demo" && !this._config.entity;
        const want = demo ? Math.floor(this._t / 10) % 4 : this._want;
        if (demo) this.shadowRoot.querySelector(".state").textContent = LABELS[want];
        let moving = want >= 0;
        this._mix = this._mix.map((m, i) => { const v = m + Math.max(-dt * 2, Math.min(dt * 2, (i === want ? 1 : 0) - m)); if (v !== m) moving = true; return v; });
        this._t += dt;
        const px = Math.round(this._canvas.clientWidth * (window.devicePixelRatio || 1)), ink = getComputedStyle(this._canvas).color, key = px + ink;
        if (!px || (!moving && this._key === key)) return;
        this._key = key;
        if (this._canvas.width !== px || this._canvas.height !== px) this._canvas.width = this._canvas.height = px;
        const g = this._canvas.getContext("2d");
        g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, px, px); g.setTransform(px / 24, 0, 0, px / 24, 0, 0);
        new Scene(g).draw(this._mix, this._t, ink);
      };
      this._seen = new IntersectionObserver((e) => {
        this._visible = e[e.length - 1].isIntersecting;
        if (this._visible && !this._frame) this._frame = requestAnimationFrame(tick);
      });
      this._seen.observe(this);
    }
    disconnectedCallback() { cancelAnimationFrame(this._frame); this._frame = 0; this._visible = false; if (this._seen) this._seen.disconnect(); this._seen = null; }
    getCardSize() { return 4; }
    getGridOptions() { return { columns: 6, min_columns: 3, rows: "auto" }; }
    static getStubConfig() { return { stage: "demo", name: "Washing machine" }; }
    static getConfigForm() {
      return { schema: [
        { name: "entity", selector: { entity: {} } },
        { name: "stage", selector: { select: { mode: "dropdown", options: ["demo", ...STAGES] } } },
        { name: "name", selector: { text: {} } },
        { name: "color", selector: { text: {} } },
        { name: "size", selector: { number: { min: 40, max: 400, mode: "box", unit_of_measurement: "px" } } },
        { name: "states", selector: { object: {} } },
      ] };
    }
  }
  if (!customElements.get("washing-machine-animation-card")) customElements.define("washing-machine-animation-card", WashingMachineAnimationCard);
  window.customCards = window.customCards || [];
  window.customCards.push({ type: "washing-machine-animation-card", name: "Washing Machine Animation", description: "An animated washing machine: wash, rinse, spin and dry", preview: true });
})();
