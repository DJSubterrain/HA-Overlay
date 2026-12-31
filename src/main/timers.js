'use strict';
const { EventEmitter } = require('events');

/**
 * Follows countdown timers in Home Assistant:
 *  - timer_list.* entities (2026.12+): each voice satellite's timers ("Hey Jarvis, set a
 *    10 minute pasta timer"), read with the timer_list.get_timers action
 *  - timer.* helpers: timers started from a dashboard, the phone app, an automation or script
 *
 * Every timer becomes an item:
 *   { key, entity, kind: 'list'|'helper', timerId, name, device, status, endsAt, remaining, total, finishedAt }
 * status is active | paused | finished. endsAt/remaining are worked out against this
 * computer's clock, so the countdown is smooth even if the clocks differ.
 *
 * Dismissing a finished timer helper is shared through Home Assistant with an event,
 * DISMISSED_EVENT { entity_id }, so other screens (a wall dashboard, another computer) can close
 * theirs too, and an automation can fire it to close the timer here.
 *
 * Events: 'update' (items), 'finished' (item), 'sources' (the entities to watch have changed)
 */
const DISMISSED_EVENT = 'ha_overlay_timer_dismissed';

class TimerWatcher extends EventEmitter {
  constructor() {
    super();
    this.ha = null;
    this.available = [];      // [{ entity_id, name, kind }]
    this.items = new Map();   // key -> item
    this.dismissed = new Set();
    this.listTimers = new Map(); // entity -> last timers from get_timers
    // Per timer list: the same device's "Stop ringing" button and "Timer ringing" sensor, if it has them.
    this.ringing = new Map();    // timer list entity -> { stop, sensor }
    this.sources = [];        // chosen entity ids; empty = all
    this.enabled = true;
    this.tickTimer = setInterval(() => this.tick(), 250);
    this.pollTimer = setInterval(() => this.poll(), 10000);
    this.findTimer = null;
    // Safety net: look for new timer entities now and then, whatever else was missed.
    this.rediscoverTimer = setInterval(() => this.rediscover(), 10 * 60000);
  }

  /**
   * Called on every (re)connect. Home Assistant accepts connections while it's still starting, before
   * its timer lists exist, so keep looking until it has finished – and again whenever entities are
   * added or removed.
   */
  async onConnected() {
    const ha = this.ha;
    if (!ha) return;
    clearTimeout(this.findTimer);
    ha.subscribe({ type: 'subscribe_events', event_type: 'entity_registry_updated' }, (ev) => {
      const d = (ev && ev.data) || {};
      if (d.action !== 'update' || (d.changes && ('entity_id' in d.changes || 'disabled_by' in d.changes))) this.rediscoverSoon(3000);
    }).catch(() => {});
    // Needs an administrator's token; without one, timer helpers are just dismissed here.
    ha.subscribe({ type: 'subscribe_events', event_type: DISMISSED_EVENT }, (ev) => this.onDismissedElsewhere(ev && ev.data)).catch(() => {});
    const running = await this.isRunning();
    await this.discover(!running);
    if (!running) this.waitUntilRunning(ha);
  }

  async isRunning() {
    try {
      const c = await this.ha.call({ type: 'get_config' });
      return !c || !c.state || c.state === 'RUNNING';
    } catch {
      return false;
    }
  }

  waitUntilRunning(ha) {
    clearTimeout(this.findTimer);
    this.findTimer = setTimeout(async () => {
      // A new connection starts its own wait.
      if (this.ha !== ha || !ha.connected) return;
      const running = await this.isRunning();
      await this.rediscover(!running);
      if (!running) this.waitUntilRunning(ha);
    }, 5000);
  }

  rediscoverSoon(ms) {
    clearTimeout(this.soonTimer);
    this.soonTimer = setTimeout(() => this.rediscover(), ms);
  }

  /** Look for timer entities again; 'sources' when that changes what to watch. */
  async rediscover(keep = false) {
    if (!this.enabled || !this.ha || !this.ha.connected) return;
    const before = JSON.stringify(this.watched());
    await this.discover(keep);
    if (JSON.stringify(this.watched()) !== before) this.emit('sources');
  }

  setClient(ha) {
    this.ha = ha;
    this.items.clear();
    this.listTimers.clear();
    this.emitUpdate();
  }

  configure(t) {
    this.enabled = t.enabled !== false;
    this.clearInHa = t.clearInHa !== false;
    this.sources = Array.isArray(t.sources) ? t.sources.slice() : [];
    if (!this.enabled) {
      this.items.clear();
      this.emitUpdate();
    } else {
      this.refreshAll();
    }
  }

  /** Timer entities to follow: what's chosen, or every timer list and helper found. */
  followed() {
    if (!this.enabled) return [];
    const all = this.available.map((a) => a.entity_id);
    return this.sources.length ? this.sources.filter((id) => /^(timer_list|timer)\./.test(id)) : all;
  }

  /** Entities to watch: the timers, plus the "Timer ringing" sensors of their devices. */
  watched() {
    const f = this.followed();
    const sensors = f.map((id) => (this.ringing.get(id) || {}).sensor).filter(Boolean);
    return [...f, ...sensors];
  }

  /** keep: Home Assistant is still starting, so don't forget timers that aren't back yet. */
  async discover(keep = false) {
    if (!this.ha || !this.ha.connected) return this.available;
    try {
      const states = await this.ha.call({ type: 'get_states' });
      const found = (states || [])
        .filter((s) => /^(timer_list|timer)\./.test(s.entity_id))
        .map((s) => ({
          entity_id: s.entity_id,
          name: (s.attributes && s.attributes.friendly_name) || s.entity_id,
          kind: s.entity_id.startsWith('timer_list.') ? 'list' : 'helper',
        }));
      const ids = new Set(found.map((a) => a.entity_id));
      const missing = keep ? this.available.filter((a) => !ids.has(a.entity_id)) : [];
      this.available = [...found, ...missing].sort((a, b) => a.name.localeCompare(b.name));
      await this.findRingingControls(states);
    } catch { /* keep what we had */ }
    return this.available;
  }

  /**
   * Voice satellites ring by themselves when a timer finishes. Many (ESPHome devices such as
   * converted Echo Dots) have a "Stop ringing" button and a "Timer ringing" sensor on the same
   * device as their timer list: find them, so dismissing here stops the ringing there and the
   * other way round.
   */
  async findRingingControls(states) {
    let reg;
    try {
      reg = await this.ha.call({ type: 'config/entity_registry/list_for_display' });
    } catch {
      return;
    }
    this.ringing.clear();
    const ents = (reg && reg.entities) || [];
    const deviceOf = new Map(ents.map((e) => [e.ei, e.di]));
    const exists = new Set((states || []).map((x) => x.entity_id));
    for (const a of this.available) {
      if (a.kind !== 'list') continue;
      const dev = deviceOf.get(a.entity_id);
      if (!dev) continue;
      const mine = ents.filter((e) => e.di === dev && exists.has(e.ei)).map((e) => e.ei);
      // Only buttons clearly meant for this, never some other "stop" the device may have.
      const stop = mine.find((id) => /^button\..*(stop_(ringing|timers?|alarm)|(timers?|alarm)_stop|dismiss_timers?)/.test(id));
      const sensor = mine.find((id) => /^binary_sensor\..*(timer_ringing|ringing)/.test(id));
      if (stop || sensor) this.ringing.set(a.entity_id, { stop, sensor });
    }
  }

  /** Called for every state change of a watched entity. */
  onState(id, st, changed) {
    if (!this.enabled || !this.watched().includes(id)) return;
    if (id.startsWith('binary_sensor.')) {
      // Stopped on the device itself (its button, or "stop"): dismiss it here too.
      if (changed && st.state === 'off') {
        for (const [list, r] of this.ringing) {
          if (r.sensor !== id) continue;
          for (const it of [...this.items.values()]) {
            if (it.entity === list && it.status === 'finished') this.dismiss(it.key);
          }
        }
      }
      return;
    }
    if (id.startsWith('timer_list.')) {
      this.refreshList(id);
    } else {
      this.fromHelper(id, st);
    }
  }

  /** Another screen, computer or automation dismissed these timer helpers. */
  onDismissedElsewhere(data) {
    const ids = [].concat((data && data.entity_id) || []);
    for (const id of ids) {
      const it = this.items.get(id);
      if (it && it.kind === 'helper' && it.status === 'finished') this.dismiss(id);
    }
  }

  refreshAll() {
    if (!this.ha || !this.ha.connected) return;
    for (const id of this.followed()) {
      if (id.startsWith('timer_list.')) this.refreshList(id);
      else if (this.ha.states[id]) this.fromHelper(id, this.ha.states[id]);
    }
  }

  poll() {
    // A timer list's state is its number of running timers, so added or removed time
    // doesn't change it: check lists with timers on them now and then.
    // Going by the state as well means a refresh that failed is tried again.
    if (!this.ha || !this.ha.connected) return;
    for (const id of this.followed()) {
      if (!id.startsWith('timer_list.')) continue;
      const known = this.listTimers.get(id) || [];
      const st = this.ha.states[id];
      if ((st && Number(st.state) > 0) || known.some((t) => t.status === 'active' || t.status === 'paused')) this.refreshList(id);
    }
  }

  async refreshList(entity) {
    if (!this.ha || !this.ha.connected) return;
    let timers;
    try {
      const r = await this.ha.call({
        type: 'call_service',
        domain: 'timer_list',
        service: 'get_timers',
        target: { entity_id: entity },
        service_data: {},
        return_response: true,
      });
      timers = findTimers(r && r.response);
    } catch {
      return;
    }
    const now = Date.now();
    const fetchedAt = now;
    this.listTimers.set(entity, timers);
    const device = deviceName(this.ha.states[entity], entity);
    const seen = new Set();
    for (const t of timers) {
      const key = entity + '#' + t.timer_id;
      seen.add(key);
      const prev = this.items.get(key);
      if (t.status === 'cancelled') { this.items.delete(key); continue; }
      const total = num(t.total_duration) || num(t.created_duration) || 0;
      if (t.status === 'active') {
        const remaining = num(t.remaining) ?? (t.finishes_at ? (Date.parse(t.finishes_at) - now) / 1000 : 0);
        this.put({
          key, entity, kind: 'list', timerId: t.timer_id, name: t.name || '', device,
          status: 'active', endsAt: fetchedAt + Math.max(0, remaining) * 1000, remaining, total,
        }, prev);
      } else if (t.status === 'paused') {
        const remaining = num(t.paused_remaining) ?? num(t.remaining) ?? 0;
        this.put({
          key, entity, kind: 'list', timerId: t.timer_id, name: t.name || '', device,
          status: 'paused', endsAt: null, remaining, total,
        }, prev);
      } else if (t.status === 'finished') {
        // Only timers we saw running (or that just ended) count as new alerts.
        const ended = t.ended_at ? Date.parse(t.ended_at) : now;
        if (prev && prev.status !== 'finished') this.finish(prev);
        else if (!prev && now - ended < 15000 && !this.dismissed.has(key)) {
          this.finish({ key, entity, kind: 'list', timerId: t.timer_id, name: t.name || '', device, total, remaining: 0 });
        }
      }
    }
    // Timers that vanished from the list: finished if their time was up, otherwise cancelled.
    for (const [key, it] of this.items) {
      if (it.entity !== entity || seen.has(key) || it.status === 'finished') continue;
      if (it.status === 'active' && it.endsAt - now < 3000) this.finish(it);
      else this.items.delete(key);
    }
    this.emitUpdate();
  }

  fromHelper(entity, st) {
    const key = entity;
    const prev = this.items.get(key);
    const a = (st && st.attributes) || {};
    const total = hms(a.duration);
    const name = a.friendly_name || entity;
    const now = Date.now();
    if (st.state === 'active') {
      const ends = a.finishes_at ? Date.parse(a.finishes_at) : now + hms(a.remaining) * 1000;
      this.put({ key, entity, kind: 'helper', name, device: '', status: 'active', endsAt: ends, remaining: (ends - now) / 1000, total }, prev);
    } else if (st.state === 'paused') {
      this.put({ key, entity, kind: 'helper', name, device: '', status: 'paused', endsAt: null, remaining: hms(a.remaining), total }, prev);
    } else if (prev && prev.status !== 'finished') {
      // Idle again: finished if the time was up, otherwise it was cancelled.
      if (prev.status === 'active' && prev.endsAt - now < 3000) this.finish(prev);
      else this.items.delete(key);
    }
    this.emitUpdate();
  }

  put(item, prev) {
    if (prev && prev.status === 'finished') return; // stays finished until dismissed
    this.dismissed.delete(item.key);
    this.items.set(item.key, { ...prev, ...item });
  }

  finish(item) {
    if (this.dismissed.has(item.key)) return;
    const done = { ...item, status: 'finished', endsAt: null, remaining: 0, finishedAt: Date.now() };
    this.items.set(item.key, done);
    this.emit('finished', done);
    this.emitUpdate();
  }

  tick() {
    const now = Date.now();
    for (const it of this.items.values()) {
      // Our clock says it's done: don't wait for Home Assistant to tell us.
      if (it.status === 'active' && it.endsAt <= now) this.finish(it);
      // Finished timers nobody dismissed go away after 10 minutes.
      if (it.status === 'finished' && now - it.finishedAt > 10 * 60000) this.dismiss(it.key);
    }
  }

  dismiss(key) {
    if (!this.items.has(key)) return;
    this.items.delete(key);
    this.dismissed.add(key);
    if (this.dismissed.size > 200) this.dismissed = new Set([...this.dismissed].slice(-100));
    this.emitUpdate();
  }

  list() {
    return [...this.items.values()].sort((a, b) =>
      (a.status === 'finished' ? 0 : 1) - (b.status === 'finished' ? 0 : 1) ||
      (a.endsAt || Infinity) - (b.endsAt || Infinity));
  }

  emitUpdate() {
    this.emit('update', this.list());
  }

  /** Pause, resume, add a minute or cancel, in Home Assistant. */
  async action(key, op) {
    const it = this.items.get(key);
    if (!it || !this.ha || !this.ha.connected) return;
    if (op === 'dismiss') {
      this.dismiss(key);
      if (it.kind === 'helper' && it.status === 'finished' && this.clearInHa) {
        try {
          await this.ha.call({ type: 'fire_event', event_type: DISMISSED_EVENT, event_data: { entity_id: it.entity } });
        } catch { /* not an administrator's token */ }
      }
      if (it.kind === 'list' && it.status === 'finished' && this.clearInHa) {
        // Stop the voice assistant ringing, then clear the timer from its list.
        const r = this.ringing.get(it.entity);
        const ringingNow = r && r.sensor && this.ha.states[r.sensor] ? this.ha.states[r.sensor].state === 'on' : true;
        if (r && r.stop && ringingNow) {
          try { await this.ha.callService('button', 'press', r.stop, {}); } catch { /* not ringing */ }
        }
        try { await this.ha.callService('timer_list', 'remove_timer', it.entity, { timer_id: it.timerId }); } catch { /* already gone */ }
      }
      return;
    }
    if (it.kind === 'list') {
      const map = { pause: 'pause_timer', resume: 'unpause_timer', add: 'add_time', cancel: 'cancel_timer' };
      if (!map[op]) return;
      const data = { timer_id: it.timerId };
      if (op === 'add') data.duration = '00:01:00';
      await this.ha.callService('timer_list', map[op], it.entity, data);
      this.refreshList(it.entity);
    } else {
      const map = { pause: 'pause', resume: 'start', add: 'change', cancel: 'cancel' };
      if (!map[op]) return;
      await this.ha.callService('timer', map[op], it.entity, op === 'add' ? { duration: '00:01:00' } : {});
    }
    if (op === 'cancel') { this.items.delete(key); this.emitUpdate(); }
  }

  stop() {
    clearInterval(this.tickTimer);
    clearInterval(this.pollTimer);
    clearInterval(this.rediscoverTimer);
    clearTimeout(this.findTimer);
    clearTimeout(this.soonTimer);
  }
}

/** The timers in a get_timers response, wherever they sit in it. */
function findTimers(resp) {
  const out = [];
  const walk = (v, depth) => {
    if (!v || depth > 5) return;
    if (Array.isArray(v)) {
      if (v.length && v.every((x) => x && typeof x === 'object' && 'timer_id' in x)) { out.push(...v); return; }
      v.forEach((x) => walk(x, depth + 1));
    } else if (typeof v === 'object') {
      Object.values(v).forEach((x) => walk(x, depth + 1));
    }
  };
  walk(resp, 0);
  return out;
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** "1:02:03" or "0:10:00" to seconds. */
function hms(v) {
  if (typeof v === 'number') return v;
  const p = String(v || '').split(':').map(Number);
  if (p.some((x) => !Number.isFinite(x))) return 0;
  return p.reduce((acc, x) => acc * 60 + x, 0);
}

function deviceName(st, entity) {
  const n = (st && st.attributes && st.attributes.friendly_name) || entity;
  return String(n).replace(/\s*timers?$/i, '').trim();
}

module.exports = { TimerWatcher, hms, findTimers, DISMISSED_EVENT };
