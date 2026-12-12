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

// ---------------------------------------------------------------------------- cover art lookup
// For players that don't send album art (or send a poor one), find the cover by artist and
// title in Apple's free iTunes Search API. Only the artist, title and album are sent.

const covers = new Map(); // key -> url ('' = none found)
const busy = new Map();   // key -> promise

const norm = (t) => String(t || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/\(.*?\)|\[.*?\]|feat\..*$|ft\..*$/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

function coverKey(p) {
  return p.title ? `${norm(p.artist)}|${norm(p.title)}|${norm(p.album)}` : '';
}

/** A cached cover for this track: a url, '' for none, or undefined if not looked up yet. */
function cachedCover(p) {
  return covers.get(coverKey(p));
}

async function lookupCover(p) {
  const key = coverKey(p);
  if (!key) return '';
  if (covers.has(key)) return covers.get(key);
  if (busy.has(key)) return busy.get(key);
  const job = (async () => {
    let url = '';
    try {
      const term = [p.artist, p.title].filter(Boolean).join(' ').slice(0, 200);
      const q = `https://itunes.apple.com/search?media=music&entity=song&limit=10&term=${encodeURIComponent(term)}`;
      const res = await fetch(q, { signal: AbortSignal.timeout(10000) });
      if (res.ok) {
        const list = ((await res.json()).results || []).filter((r) => r.artworkUrl100);
        const a = norm(p.artist), t = norm(p.title), al = norm(p.album);
        const score = (r) => (norm(r.trackName) === t ? 4 : norm(r.trackName).includes(t) ? 2 : 0)
          + (a && norm(r.artistName).includes(a.split(' ')[0]) ? 3 : 0)
          + (al && norm(r.collectionName) === al ? 2 : 0);
        const best = list.map((r) => [score(r), r]).sort((x, y) => y[0] - x[0])[0];
        // Needs the title and (if known) the artist to match, so a wrong cover isn't shown.
        if (best && best[0] >= (a ? 5 : 4)) url = best[1].artworkUrl100.replace(/\/\d+x\d+bb\./, '/600x600bb.');
      }
    } catch { /* offline or blocked: just no cover */ }
    covers.set(key, url);
    if (covers.size > 300) covers.delete(covers.keys().next().value);
    busy.delete(key);
    return url;
  })();
  busy.set(key, job);
  return job;
}

module.exports = { describe, serviceFor, F, cachedCover, lookupCover };
