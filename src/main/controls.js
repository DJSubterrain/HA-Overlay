'use strict';
const mdi = require('@mdi/js');

/** Domains that can be added as a control tile, with how a tap behaves. */
const KINDS = {
  light: 'toggle', switch: 'toggle', fan: 'toggle', input_boolean: 'toggle', automation: 'toggle',
  siren: 'toggle', humidifier: 'toggle',
  scene: 'run', script: 'run', button: 'run', input_button: 'run',
  lock: 'lock', cover: 'cover', media_player: 'media',
  sensor: 'read', binary_sensor: 'read', climate: 'climate', weather: 'read',
  input_number: 'read', input_datetime: 'read', calendar: 'read', person: 'read', device_tracker: 'read',
};

// What on/off mean for common kinds of binary sensor.
const BINARY_WORDS = {
  door: ['Open', 'Closed'], window: ['Open', 'Closed'], opening: ['Open', 'Closed'], garage_door: ['Open', 'Closed'],
  motion: ['Motion', 'Clear'], occupancy: ['Occupied', 'Clear'], presence: ['Home', 'Away'], moisture: ['Wet', 'Dry'],
  smoke: ['Smoke!', 'Clear'], gas: ['Gas!', 'Clear'], problem: ['Problem', 'OK'], running: ['Running', 'Stopped'],
  plug: ['Plugged in', 'Unplugged'], power: ['On', 'Off'], battery: ['Low', 'OK'], lock: ['Unlocked', 'Locked'],
  connectivity: ['Connected', 'Disconnected'], light: ['Light', 'Dark'], vibration: ['Vibrating', 'Still'],
};

const DAY_MS = 86400000;
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** 'Today', 'Tomorrow', 'Thu (in 3 days)', 'in 12 days' – for dates like bin day. */
function daysWords(n, date) {
  if (n < 0) return n === -1 ? 'Yesterday' : `${-n} days ago`;
  if (n === 0) return 'Today';
  if (n === 1) return 'Tomorrow';
  if (n < 7 && date) return date.toLocaleDateString([], { weekday: 'long' });
  return `in ${n} days`;
}

/** '5 min ago', 'in 2 h', 'Thu 07:00'. */
function whenWords(ts, now = Date.now()) {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return null;
  const diff = d.getTime() - now;
  const m = Math.round(Math.abs(diff) / 60000);
  if (m < 1) return 'Just now';
  if (m < 60) return diff < 0 ? `${m} min ago` : `in ${m} min`;
  if (m < 24 * 60 && diff > 0) return `in ${Math.round(m / 60)} h`;
  if (m < 24 * 60) return `${Math.round(m / 60)} h ago`;
  const days = Math.round((startOfDay(d) - startOfDay(new Date(now))) / DAY_MS);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return Math.abs(days) < 7 ? `${d.toLocaleDateString([], { weekday: 'short' })} ${time}` : d.toLocaleDateString();
}

function sensorText(st) {
  const s = st.state;
  const a = st.attributes || {};
  if (a.device_class === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [y, mo, d] = s.split('-').map(Number);
    const date = new Date(y, mo - 1, d);
    return daysWords(Math.round((date.getTime() - startOfDay(new Date())) / DAY_MS), date);
  }
  if (a.device_class === 'timestamp') return whenWords(s) || s;
  const n = Number(s);
  if (s !== '' && Number.isFinite(n)) {
    const unit = String(a.unit_of_measurement || '');
    // "days until" sensors (bin day, MOT, birthdays…)
    if (/^(d|day|days)$/i.test(unit) && Number.isInteger(n)) return daysWords(n);
    const shown = Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10);
    return shown + (unit ? (/^[°%]/.test(unit) ? unit : ' ' + unit) : '');
  }
  return CAP(s);
}

const DEFAULT_ICONS = {
  light: ['mdiLightbulbOn', 'mdiLightbulbOutline'],
  switch: ['mdiToggleSwitch', 'mdiToggleSwitchOffOutline'],
  fan: ['mdiFan', 'mdiFanOff'],
  input_boolean: ['mdiCheckCircle', 'mdiCheckCircleOutline'],
  automation: ['mdiRobot', 'mdiRobotOff'],
  siren: ['mdiBullhorn', 'mdiBullhorn'],
  humidifier: ['mdiPower', 'mdiPower'],
  scene: ['mdiPalette', 'mdiPalette'],
  script: ['mdiScriptText', 'mdiScriptTextOutline'],
  button: ['mdiGestureTapButton', 'mdiGestureTapButton'],
  input_button: ['mdiGestureTapButton', 'mdiGestureTapButton'],
  lock: ['mdiLockOpenVariant', 'mdiLock'],
  cover: ['mdiWindowShutterOpen', 'mdiWindowShutter'],
  media_player: ['mdiSpeaker', 'mdiSpeakerOff'],
  sensor: ['mdiGauge', 'mdiGauge'],
  binary_sensor: ['mdiCheckboxMarkedCircle', 'mdiCheckboxBlankCircleOutline'],
  climate: ['mdiThermostat', 'mdiThermostat'],
  input_number: ['mdiRayVertex', 'mdiRayVertex'],
  input_datetime: ['mdiCalendarClock', 'mdiCalendarClock'],
  calendar: ['mdiCalendar', 'mdiCalendar'],
  person: ['mdiAccount', 'mdiAccountOutline'],
  device_tracker: ['mdiCellphone', 'mdiCellphone'],
  weather: ['mdiWeatherPartlyCloudy', 'mdiWeatherPartlyCloudy'],
};

function iconByName(name) {
  if (!name || typeof name !== 'string' || !name.startsWith('mdi:')) return null;
  const key = 'mdi' + name.slice(4).split('-').map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('');
  return mdi[key] || null;
}

const domainOf = (id) => String(id).split('.')[0];

function isActive(domain, state) {
  if (domain === 'climate') return !['off', 'unavailable', 'unknown'].includes(state);
  if (domain === 'person' || domain === 'device_tracker') return state === 'home';
  if (domain === 'lock') return state !== 'locked';
  if (domain === 'cover') return ['open', 'opening'].includes(state);
  if (domain === 'media_player') return state === 'playing';
  if (domain === 'script') return state === 'on';
  return state === 'on';
}

function iconFor(entityId, st, override) {
  const domain = domainOf(entityId);
  const active = isActive(domain, st && st.state);
  const own = iconByName(override) || iconByName(st && st.attributes && st.attributes.icon);
  if (own) return own;
  const pair = DEFAULT_ICONS[domain] || ['mdiCircleOutline', 'mdiCircleOutline'];
  return mdi[active ? pair[0] : pair[1]] || mdi.mdiCircleOutline;
}

const CAP = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ') : '');

function stateText(domain, st) {
  if (!st || st.state === undefined) return '…';
  const s = st.state;
  const a = st.attributes || {};
  if (s === 'unavailable') return 'Unavailable';
  if (s === 'unknown' && KINDS[domain] !== 'run') return 'Unknown';
  switch (domain) {
    case 'light':
      if (s === 'on' && typeof a.brightness === 'number') return Math.round((a.brightness / 255) * 100) + '%';
      return CAP(s);
    case 'scene': case 'button': case 'input_button':
      return 'Tap to run';
    case 'script':
      return s === 'on' ? 'Running' : 'Tap to run';
    case 'sensor': case 'input_number':
      return sensorText(st);
    case 'binary_sensor': {
      const w = BINARY_WORDS[a.device_class];
      return w ? (s === 'on' ? w[0] : w[1]) : CAP(s);
    }
    case 'input_datetime':
      return a.has_date && !a.has_time ? sensorText({ state: s, attributes: { device_class: 'date' } }) : (whenWords(s) || s);
    case 'person': case 'device_tracker':
      return s === 'not_home' ? 'Away' : CAP(s);
    case 'calendar':
      return a.message ? `${s === 'on' ? 'Now: ' : ''}${a.message}` : 'Nothing on';
    case 'climate': {
      const now = a.current_temperature != null ? `${a.current_temperature}°` : '';
      if (s === 'off') return now ? `Off · ${now}` : 'Off';
      const target = a.temperature != null ? `${a.temperature}°` : '';
      return [now, target && `set ${target}`].filter(Boolean).join(' · ') || CAP(s);
    }
    case 'weather':
      return a.temperature != null ? `${CAP(s)} · ${a.temperature}°` : CAP(s);
    case 'lock':
      return CAP(s);
    default:
      return CAP(s);
  }
}

function colorFor(domain, st) {
  if (!st) return null;
  const a = st.attributes || {};
  if (domain === 'light' && st.state === 'on') {
    if (Array.isArray(a.rgb_color)) return `rgb(${a.rgb_color.join(',')})`;
    return '#ffc857';
  }
  if (domain === 'lock' && st.state !== 'locked') return '#ff7a6b';
  return null;
}

/** Everything the overlay needs to draw one tile. */
function describe(control, st) {
  const id = control.entity_id;
  const domain = domainOf(id);
  return {
    entity_id: id,
    domain,
    kind: KINDS[domain] || 'read',
    name: control.name || (st && st.attributes && st.attributes.friendly_name) || id,
    state: st ? st.state : undefined,
    text: stateText(domain, st),
    active: !!st && isActive(domain, st.state),
    unavailable: !st || st.state === 'unavailable',
    color: colorFor(domain, st),
    icon: iconFor(id, st, control.icon),
    brightness: st && st.attributes && typeof st.attributes.brightness === 'number'
      ? Math.round((st.attributes.brightness / 255) * 100) : null,
    // Thermostats: up/down arrows when it takes one target temperature.
    climate: domain === 'climate' && st ? {
      target: typeof st.attributes.temperature === 'number' ? st.attributes.temperature : null,
      step: st.attributes.target_temp_step || (String(st.attributes.temperature_unit || '').includes('F') ? 1 : 0.5),
      min: st.attributes.min_temp, max: st.attributes.max_temp,
      heating: st.attributes.hvac_action === 'heating' || st.attributes.hvac_action === 'cooling',
    } : null,
  };
}

/** The Home Assistant action for a tap (or a brightness step) on a tile. */
function actionFor(entityId, st, op, value) {
  const domain = domainOf(entityId);
  if (op === 'settemp' && domain === 'climate') {
    const a = (st && st.attributes) || {};
    let t = Number(value);
    if (!Number.isFinite(t)) return null;
    if (typeof a.min_temp === 'number') t = Math.max(a.min_temp, t);
    if (typeof a.max_temp === 'number') t = Math.min(a.max_temp, t);
    return ['climate', 'set_temperature', { temperature: Math.round(t * 10) / 10 }];
  }
  if (op === 'temp' && domain === 'climate') {
    const a = (st && st.attributes) || {};
    if (typeof a.temperature !== 'number') return null;
    const step = a.target_temp_step || 0.5;
    let t = Math.round((a.temperature + Math.sign(Number(value) || 0) * step) / step) * step;
    if (typeof a.min_temp === 'number') t = Math.max(a.min_temp, t);
    if (typeof a.max_temp === 'number') t = Math.min(a.max_temp, t);
    return ['climate', 'set_temperature', { temperature: Math.round(t * 10) / 10 }];
  }
  if (op === 'brightness' && domain === 'light') {
    return ['light', 'turn_on', { brightness_step_pct: Math.max(-100, Math.min(100, Number(value) || 0)) }];
  }
  switch (KINDS[domain]) {
    case 'toggle': return [domain, 'toggle', {}];
    case 'run':
      if (domain === 'scene' || domain === 'script') return [domain, 'turn_on', {}];
      return [domain, 'press', {}];
    case 'lock': return ['lock', st && st.state === 'locked' ? 'unlock' : 'lock', {}];
    case 'cover': return ['cover', 'toggle', {}];
    case 'media': return ['media_player', 'media_play_pause', {}];
    default: return null;
  }
}

module.exports = { KINDS, domainOf, describe, actionFor, iconFor, mdi, sensorText, whenWords };
