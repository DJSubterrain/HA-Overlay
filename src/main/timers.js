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
 * Events: 'update' (items), 'finished' (item)
 */
class TimerWatcher extends EventEmitter {
  constructor() {
    super();
    this.ha = null;
    this.available = [];      // [{ entity_id, name, kind }]
    this.items = new Map();   // key -> item
    this.dismissed = new Set();
    this.listTimers = new Map(); // entity -> last timers from get_timers
    this.sources = [];        // chosen entity ids; empty = all
    this.enabled = true;
    this.tickTimer = setInterval(() => this.tick(), 250);
    this.pollTimer = setInterval(() => this.poll(), 10000);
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

  /** Entities to watch: what's chosen, or every timer list and helper found. */
  watched() {
    if (!this.enabled) return [];
    const all = this.available.map((a) => a.entity_id);
    return this.sources.length ? this.sources.filter((id) => /^(timer_list|timer)\./.test(id)) : all;
  }

  async discover() {
    if (!this.ha || !this.ha.connected) return this.available;
    try {
      const states = await this.ha.call({ type: 'get_states' });
      this.available = (states || [])
        .filter((s) => /^(timer_list|timer)\./.test(s.entity_id))
        .map((s) => ({
          entity_id: s.entity_id,
          name: (s.attributes && s.attributes.friendly_name) || s.entity_id,
          kind: s.entity_id.startsWith('timer_list.') ? 'list' : 'helper',
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch { /* keep what we had */ }
    return this.available;
  }

  /** Called for every state change of a watched entity. */
  onState(id, st, changed) {
    if (!this.enabled || !this.watched().includes(id)) return;
    if (id.startsWith('timer_list.')) {
      if (changed || !this.listTimers.has(id)) this.refreshList(id);
    } else {
      this.fromHelper(id, st);
    }
  }

  refreshAll() {
    if (!this.ha || !this.ha.connected) return;
    for (const id of this.watched()) {
      if (id.startsWith('timer_list.')) this.refreshList(id);
      else if (this.ha.states[id]) this.fromHelper(id, this.ha.states[id]);
    }
  }

  poll() {
    // A timer list's state is its number of running timers, so added or removed time
    // doesn't change it: check lists with timers on them now and then.
    for (const [id, timers] of this.listTimers) {
      if (timers.some((t) => t.status === 'active' || t.status === 'paused')) this.refreshList(id);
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
      // Also clear the finished timer from the voice assistant's list in Home Assistant.
      if (it.kind === 'list' && it.status === 'finished' && this.clearInHa) {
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

module.exports = { TimerWatcher, hms, findTimers };
