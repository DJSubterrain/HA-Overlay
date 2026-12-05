'use strict';
const mdi = require('@mdi/js');

/** Domains that can be added as a control tile, with how a tap behaves. */
const KINDS = {
  light: 'toggle', switch: 'toggle', fan: 'toggle', input_boolean: 'toggle', automation: 'toggle',
  siren: 'toggle', humidifier: 'toggle',
  scene: 'run', script: 'run', button: 'run', input_button: 'run',
  lock: 'lock', cover: 'cover', media_player: 'media',
  sensor: 'read', binary_sensor: 'read', climate: 'read', weather: 'read',
};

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
  weather: ['mdiWeatherPartlyCloudy', 'mdiWeatherPartlyCloudy'],
};

function iconByName(name) {
  if (!name || typeof name !== 'string' || !name.startsWith('mdi:')) return null;
  const key = 'mdi' + name.slice(4).split('-').map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('');
  return mdi[key] || null;
}

const domainOf = (id) => String(id).split('.')[0];

function isActive(domain, state) {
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
    case 'sensor':
      return s + (a.unit_of_measurement ? ' ' + a.unit_of_measurement : '');
    case 'climate':
      return a.current_temperature != null ? `${a.current_temperature}°` : CAP(s);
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
  };
}

/** The Home Assistant action for a tap (or a brightness step) on a tile. */
function actionFor(entityId, st, op, value) {
  const domain = domainOf(entityId);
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

module.exports = { KINDS, domainOf, describe, actionFor, iconFor, mdi };
