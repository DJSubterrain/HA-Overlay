'use strict';
/*
 * Media player panel: what a Home Assistant media_player is playing, and the actions its buttons send.
 * Works with any media_player – Music Assistant, Spotify, Google Cast, Sonos – using what each reports.
 */

// MediaPlayerEntityFeature bits (homeassistant/components/media_player/const.py)
const F = {
  PAUSE: 1, SEEK: 2, VOLUME_SET: 4, VOLUME_MUTE: 8, PREVIOUS_TRACK: 16, NEXT_TRACK: 32,
  TURN_ON: 128, TURN_OFF: 256, VOLUME_STEP: 1024, STOP: 4096, PLAY: 16384, SHUFFLE_SET: 32768,
  REPEAT_SET: 262144,
};

const has = (features, bit) => (Number(features) & bit) === bit;

/** What the panel needs to draw one player. */
function describe(entityId, st) {
  const a = (st && st.attributes) || {};
  const f = a.supported_features || 0;
  const state = (st && st.state) || 'unavailable';
  return {
    entity_id: entityId,
    name: a.friendly_name || entityId,
    state,
    title: a.media_title || '',
    artist: a.media_artist || a.media_album_artist || '',
    album: a.media_album_name || '',
    // Where it plays from: an app (Spotify), a source (TV input) or a channel.
    source: a.app_name || a.source || a.media_channel || '',
    picture: a.entity_picture_local || a.entity_picture || '',
    duration: Number(a.media_duration) || 0,
    position: Number(a.media_position) || 0,
    positionAt: a.media_position_updated_at ? Date.parse(a.media_position_updated_at) : 0,
    volume: typeof a.volume_level === 'number' ? a.volume_level : null,
    muted: !!a.is_volume_muted,
    shuffle: a.shuffle === true,
    repeat: ['off', 'all', 'one'].includes(a.repeat) ? a.repeat : 'off',
    can: {
      playPause: has(f, F.PAUSE) || has(f, F.PLAY),
      prev: has(f, F.PREVIOUS_TRACK),
      next: has(f, F.NEXT_TRACK),
      seek: has(f, F.SEEK),
      volume: has(f, F.VOLUME_SET),
      volumeStep: has(f, F.VOLUME_STEP),
      mute: has(f, F.VOLUME_MUTE),
      shuffle: has(f, F.SHUFFLE_SET) && typeof a.shuffle === 'boolean',
      repeat: has(f, F.REPEAT_SET) && typeof a.repeat === 'string',
      on: has(f, F.TURN_ON),
      off: has(f, F.TURN_OFF),
    },
  };
}

/** The Home Assistant action for a button on the panel, or null for one it doesn't know. */
function serviceFor(action, value, current) {
  switch (action) {
    case 'playPause': return ['media_play_pause', {}];
    case 'prev': return ['media_previous_track', {}];
    case 'next': return ['media_next_track', {}];
    case 'seek': {
      const v = Number(value);
      return Number.isFinite(v) && v >= 0 ? ['media_seek', { seek_position: Math.round(v) }] : null;
    }
    case 'volume': {
      const v = Number(value);
      return Number.isFinite(v) ? ['volume_set', { volume_level: Math.max(0, Math.min(1, v)) }] : null;
    }
    case 'volumeUp': return ['volume_up', {}];
    case 'volumeDown': return ['volume_down', {}];
    case 'mute': return ['volume_mute', { is_volume_muted: !(current && current.muted) }];
    case 'shuffle': return ['shuffle_set', { shuffle: !(current && current.shuffle) }];
    case 'repeat': {
      const next = { off: 'all', all: 'one', one: 'off' }[(current && current.repeat) || 'off'];
      return ['repeat_set', { repeat: next }];
    }
    case 'power': {
      const off = !current || ['off', 'standby', 'unavailable'].includes(current.state);
      return [off ? 'turn_on' : 'turn_off', {}];
    }
    default: return null;
  }
}

module.exports = { describe, serviceFor, F };
