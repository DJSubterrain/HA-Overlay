'use strict';
/*
 * Alerts: "tell me when <entity> changes to <state>" (washer finished, parcel on its way…),
 * shown on the desktop and, if chosen, sent to phones through the Home Assistant app.
 * Also Do not disturb hours.
 */

const QUIET_STATES = ['unavailable', 'unknown', ''];

// ---------------------------------------------------------------------------- rules

/** Does this change match the rule? old/neu are state strings. */
function matches(rule, oldState, newState) {
  if (!rule || !rule.enabled) return false;
  if (oldState === newState) return false;
  // Restarts and dropouts (unavailable → on) aren't real changes.
  if (QUIET_STATES.includes(oldState) || QUIET_STATES.includes(newState)) return false;
  switch (rule.when) {
    case 'to': return newState === rule.to;
    case 'up': {
      const a = Number(oldState), b = Number(newState);
      return Number.isFinite(a) && Number.isFinite(b) && b > a;
    }
    case 'any': return true;
    default: return false;
  }
}

/** A state as people say it: 'finished', 'running_rinse' -> 'Running rinse'. */
function pretty(state, unit) {
  const s = String(state ?? '').replace(/_/g, ' ');
  const t = s.charAt(0).toUpperCase() + s.slice(1);
  return unit ? `${t} ${unit}` : t;
}

/** Fill {name}, {state} and {old} in the rule's words. */
function words(rule, name, st, oldState) {
  const unit = (st && st.attributes && st.attributes.unit_of_measurement) || '';
  const fill = (t) => String(t || '')
    .replace(/\{name\}/g, name)
    .replace(/\{state\}/g, pretty(st && st.state, unit))
    .replace(/\{old\}/g, pretty(oldState, unit));
  return {
    title: fill(rule.title) || name,
    message: fill(rule.message) || `${name}: ${pretty(st && st.state, unit)}`,
  };
}

// ---------------------------------------------------------------------------- Do not disturb

const toMin = (hhmm) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ''));
  return m ? Math.min(23, +m[1]) * 60 + Math.min(59, +m[2]) : null;
};

// A phone's (or speaker's) Do not disturb counts as on in any of these states. Android's sensor
// reports off / priority_only / alarms_only / total_silence; iOS Focus and switches report on / off.
const isOnDnd = (state) => !['off', 'unavailable', 'unknown', '', undefined, null].includes(state);

/** Which followed devices have Do not disturb on right now. */
function followedOn(dnd, states) {
  return (dnd && Array.isArray(dnd.follow) ? dnd.follow : []).filter((id) => states && states[id] && isOnDnd(states[id].state));
}

/**
 * Is it a quiet time now? Paused-until counts, then a followed phone's own Do not disturb
 * (so its night-time schedule silences the PC too), then the weekly schedule.
 */
function isQuiet(dnd, now = new Date(), states = null) {
  if (!dnd) return false;
  if (dnd.until && dnd.until > now.getTime()) return true;
  if (followedOn(dnd, states).length) return true;
  if (!dnd.enabled) return false;
  const from = toMin(dnd.from), to = toMin(dnd.to);
  if (from == null || to == null || from === to) return false;
  const m = now.getHours() * 60 + now.getMinutes();
  const days = Array.isArray(dnd.days) && dnd.days.length ? dnd.days : [0, 1, 2, 3, 4, 5, 6];
  const today = now.getDay();
  if (from < to) return m >= from && m < to && days.includes(today);
  // Overnight (22:00–07:00): the small hours belong to the day it started.
  if (m >= from) return days.includes(today);
  if (m < to) return days.includes((today + 6) % 7);
  return false;
}

// ---------------------------------------------------------------------------- automation for phones

/** Automation id for a rule's "even when this PC is off" phone alert. */
const automationId = (rule) => `ha_overlay_${rule.id}`;

/** Home Assistant template text for the rule's words (so the automation says the same). */
function templated(text, name) {
  return String(text || '')
    .replace(/\{\{|\}\}|\{%|%\}/g, '') // the person's own text can't run templates
    .replace(/\{name\}/g, name)
    .replace(/\{state\}/g, "{{ trigger.to_state.state | replace('_', ' ') | capitalize }}")
    .replace(/\{old\}/g, "{{ trigger.from_state.state | replace('_', ' ') | capitalize }}");
}

/** The automation that sends this rule's phone alert from Home Assistant itself. */
function automationFor(rule, name) {
  const trigger = { trigger: 'state', entity_id: rule.entity_id, not_from: ['unavailable', 'unknown'], not_to: ['unavailable', 'unknown'] };
  if (rule.when === 'to') trigger.to = rule.to;
  const conditions = rule.when === 'up'
    ? [{ condition: 'template', value_template: '{{ trigger.to_state.state | float(0) > trigger.from_state.state | float(0) }}' }]
    : [];
  const title = templated(rule.title, name) || name;
  const message = templated(rule.message, name) || `${name}: ${templated('{state}', name)}`;
  return {
    alias: `HA Overlay – ${rule.name || name}`,
    description: 'Made by HA Overlay for a phone alert that works when the PC is off. Change or remove it in HA Overlay › Settings › Notifications.',
    triggers: [trigger],
    conditions,
    actions: rule.phone.map((svc) => ({ action: `notify.${svc}`, data: { title, message } })),
    mode: 'queued',
  };
}

module.exports = { matches, words, pretty, isQuiet, followedOn, automationId, automationFor };
