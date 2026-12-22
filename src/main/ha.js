'use strict';
const { EventEmitter } = require('events');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Home Assistant WebSocket client: authenticates with a long-lived token, keeps a live
 * copy of the watched entities' states, and sends commands/subscriptions (used for
 * calling services and WebRTC signalling). Reconnects on its own.
 *
 * Events: 'status' (text), 'connected', 'state' (entityId, {state, attributes}, changed)
 */
class HaClient extends EventEmitter {
  /**
   * remoteUrl (optional): the Home Assistant Link / remote address, used when the local one can't
   * be reached (a laptop away from home). While on it, the local address is tried again every few
   * minutes and used as soon as it answers.
   */
  constructor(baseUrl, token, remoteUrl = '') {
    super();
    const clean = (u) => String(u || '').trim().replace(/\/+$/, '');
    this.bases = [clean(baseUrl), clean(remoteUrl)].filter((u, i, a) => u && a.indexOf(u) === i);
    if (!this.bases.length) this.bases = [''];
    this.active = 0;
    this.probeTimer = null;
    this.token = token;
    this.ws = null;
    this.nextId = 0;
    this.pending = new Map();
    this.subs = new Map();
    this.states = {};
    this.watch = [];
    this.entitySub = null;
    this.stopped = false;
    this.connected = false;
    this.pingTimer = null;
  }

  get base() { return this.bases[this.active] || this.bases[0]; }
  get remote() { return this.active > 0; }

  get wsUrl() {
    return this.base.replace(/^http/i, 'ws') + '/api/websocket';
  }

  start(watch) {
    this.watch = [...new Set((watch || []).filter(Boolean))];
    this.loop();
  }

  stop() {
    this.stopped = true;
    this.teardown();
  }

  async loop() {
    const backoff = [2, 5, 10, 30, 60];
    let attempt = 0;
    while (!this.stopped) {
      this.emit('status', 'Connecting…');
      try {
        const r = await this.connect();
        if (r === 'invalid') {
          this.emit('status', 'Token rejected – check Settings');
          return;
        }
        attempt = 0;
        this.connected = true;
        this.emit('status', this.remote ? 'Connected via remote address' : 'Connected');
        this.emit('connected');
        if (this.remote) this.startProbe();
        await this.subscribeEntities();
        await this.closed;
      } catch (e) {
        if (!this.stopped) this.emit('status', 'Can’t reach Home Assistant' + (this.bases.length > 1 ? (this.remote ? ' (remote)' : ' (local)') : '') + ': ' + (e && e.message ? e.message : e));
        // Try the other address straight away before waiting.
        if (!this.stopped && this.bases.length > 1 && attempt % 2 === 0) {
          this.active = (this.active + 1) % this.bases.length;
          attempt++;
          this.teardown();
          continue;
        }
      } finally {
        this.connected = false;
        clearInterval(this.probeTimer);
        this.teardown();
      }
      if (this.stopped) break;
      this.emit('status', 'Disconnected – retrying');
      await sleep(backoff[Math.min(attempt++, backoff.length - 1)] * 1000);
    }
  }

  connect() {
    return new Promise((resolve, reject) => {
      let ws;
      try {
        ws = new WebSocket(this.wsUrl);
      } catch (e) {
        reject(e);
        return;
      }
      this.ws = ws;
      let authed = false;
      const timer = setTimeout(() => {
        reject(new Error('timed out'));
        try { ws.close(); } catch {}
      }, 15000);

      this.closed = new Promise((done) => {
        ws.addEventListener('close', () => {
          clearTimeout(timer);
          if (!authed) reject(new Error('connection closed'));
          done();
        });
      });
      ws.addEventListener('error', () => {}); // 'close' follows

      ws.addEventListener('message', (ev) => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (!authed) {
          if (msg.type === 'auth_required') {
            ws.send(JSON.stringify({ type: 'auth', access_token: this.token }));
          } else if (msg.type === 'auth_ok') {
            authed = true;
            clearTimeout(timer);
            this.startPing();
            resolve('ok');
          } else if (msg.type === 'auth_invalid') {
            authed = true;
            clearTimeout(timer);
            resolve('invalid');
            try { ws.close(); } catch {}
          }
          return;
        }
        (Array.isArray(msg) ? msg : [msg]).forEach((m) => this.dispatch(m));
      });
    });
  }

  /** On the remote address: every 3 minutes, see whether the local one answers again. */
  startProbe() {
    clearInterval(this.probeTimer);
    this.probeTimer = setInterval(async () => {
      if (!this.remote || !this.connected) return;
      try {
        const res = await fetch(this.bases[0] + '/api/', { headers: { Authorization: `Bearer ${this.token}` }, signal: AbortSignal.timeout(4000) });
        if (!res.ok) return;
        this.active = 0;
        try { this.ws && this.ws.close(); } catch {}
      } catch { /* still away from home */ }
    }, 180000);
  }

  startPing() {
    clearInterval(this.pingTimer);
    this.pingTimer = setInterval(async () => {
      try {
        await this.call({ type: 'ping' }, 10000);
      } catch {
        try { this.ws && this.ws.close(); } catch {}
      }
    }, 30000);
  }

  dispatch(m) {
    if (typeof m.id !== 'number') return;
    if (m.type === 'event') {
      const h = this.subs.get(m.id);
      if (h) { try { h(m.event); } catch {} }
      return;
    }
    if (m.type === 'result' || m.type === 'pong') {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.type === 'pong' || m.success) p.resolve(m.result);
      else p.reject(new Error((m.error && m.error.message) || 'Request failed'));
    }
  }

  send(msg) {
    if (!this.ws || this.ws.readyState !== 1) throw new Error('Not connected to Home Assistant');
    this.ws.send(JSON.stringify(msg));
  }

  call(msg, timeout = 20000) {
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Home Assistant didn’t answer'));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.send({ ...msg, id });
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e);
      }
    });
  }

  /** Starts a subscription; resolves with its id. Events can arrive before the result. */
  async subscribe(msg, onEvent) {
    const id = this.nextId + 1;
    this.subs.set(id, onEvent);
    try {
      await this.call(msg);
    } catch (e) {
      this.subs.delete(id);
      throw e;
    }
    return id;
  }

  async unsubscribe(id) {
    if (!this.subs.has(id)) return;
    this.subs.delete(id);
    try { await this.call({ type: 'unsubscribe_events', subscription: id }, 5000); } catch {}
  }

  /** One at a time, so a change of the list never leaves an older subscription running. */
  subscribeEntities() {
    const run = (this.subscribing || Promise.resolve()).catch(() => {}).then(() => this.resubscribe());
    this.subscribing = run;
    return run;
  }

  async resubscribe() {
    if (this.entitySub != null) await this.unsubscribe(this.entitySub);
    this.entitySub = null;
    if (!this.watch.length) return;
    this.entitySub = await this.subscribe(
      { type: 'subscribe_entities', entity_ids: this.watch },
      (ev) => this.onEntities(ev)
    );
  }

  async setWatch(list) {
    const next = [...new Set((list || []).filter(Boolean))];
    if (JSON.stringify(next) === JSON.stringify(this.watch)) return;
    this.watch = next;
    if (!this.connected) return;
    await this.subscribeEntities();
  }

  onEntities(ev) {
    // "a" = full states (initial, or after a reconnect): stored without counting as a change,
    // so a ring that happened while we were offline doesn't pop up later.
    if (ev.a) {
      for (const [id, v] of Object.entries(ev.a)) {
        this.states[id] = { state: v.s, attributes: v.a || {} };
        this.emit('state', id, this.states[id], false);
      }
    }
    if (ev.c) {
      for (const [id, d] of Object.entries(ev.c)) {
        const cur = this.states[id] || { state: '', attributes: {} };
        const old = cur.state;
        const plus = d['+'] || {};
        if (plus.s !== undefined) cur.state = plus.s;
        if (plus.a) Object.assign(cur.attributes, plus.a);
        if (d['-'] && Array.isArray(d['-'].a)) for (const k of d['-'].a) delete cur.attributes[k];
        this.states[id] = cur;
        this.emit('state', id, cur, plus.s !== undefined && plus.s !== old);
      }
    }
    if (ev.r) {
      for (const id of ev.r) {
        delete this.states[id];
        this.emit('state', id, { state: 'unavailable', attributes: {} }, false);
      }
    }
  }

  callService(domain, service, entityId, data = {}) {
    return this.call({
      type: 'call_service',
      domain,
      service,
      target: { entity_id: entityId },
      service_data: data,
    });
  }

  /** Home Assistant's REST API (for what the websocket has no command for, like automation config). */
  async rest(method, apiPath, body) {
    const res = await fetch(this.base + apiPath, {
      method,
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (!res.ok) throw new Error((data && data.message) || `Home Assistant returned ${res.status}`);
    return data;
  }

  async snapshot(cameraEntity) {
    // Image entities (image.*) have their own proxy.
    const kind = String(cameraEntity).startsWith('image.') ? 'image_proxy' : 'camera_proxy';
    const res = await fetch(`${this.base}/api/${kind}/${cameraEntity}`, {
      headers: { Authorization: `Bearer ${this.token}` },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`camera returned ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    return `data:${res.headers.get('content-type') || 'image/jpeg'};base64,${buf.toString('base64')}`;
  }

  /**
   * A picture a state points to (album art's entity_picture), as a data URL. Home Assistant's own
   * addresses get the token; a picture elsewhere on the internet is fetched without it.
   */
  async image(url) {
    if (!url || typeof url !== 'string') throw new Error('no picture');
    const own = url.startsWith('/') || url.startsWith(this.base + '/');
    const full = url.startsWith('/') ? this.base + url : url;
    // Elsewhere: https, or plain http on the home network (Music Assistant serves its artwork that way).
    const local = /^http:\/\/(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|[a-z0-9-]+\.local(:|\/))/i.test(full);
    if (!own && !/^https:\/\//i.test(full) && !local) throw new Error('picture not on Home Assistant');
    const res = await fetch(full, {
      headers: own ? { Authorization: `Bearer ${this.token}` } : {},
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`picture returned ${res.status}`);
    const type = res.headers.get('content-type') || 'image/jpeg';
    if (!/^image\//.test(type)) throw new Error('not a picture');
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 8 * 1024 * 1024) throw new Error('picture too big');
    return `data:${type};base64,${buf.toString('base64')}`;
  }

  teardown() {
    clearInterval(this.pingTimer);
    const ws = this.ws;
    this.ws = null;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error('Disconnected from Home Assistant'));
    }
    this.pending.clear();
    this.subs.clear();
    this.entitySub = null;
    try { ws && ws.close(); } catch {}
  }

  /** One-off: connect, check the token, return every entity's state. Used by Settings. */
  static async fetchStates(baseUrl, token) {
    const c = new HaClient(baseUrl, token);
    try {
      const r = await c.connect();
      if (r === 'invalid') throw new Error('Home Assistant rejected the token.');
      return await c.call({ type: 'get_states' });
    } finally {
      c.stopped = true;
      c.teardown();
    }
  }
}

module.exports = { HaClient };
