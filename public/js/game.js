import qrcode from '/vendor/qrcode.mjs';

/* Katebox Arcade — Asteroid Beat. A music-synced multiplayer ring rhythm game. */

const KONAMI = [
  'ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown',
  'ArrowLeft', 'ArrowRight', 'ArrowLeft', 'ArrowRight',
  'KeyB', 'KeyA',
];

const COURT_W = 1200;
const COURT_H = 675;
const CENTER = { x: COURT_W / 2, y: COURT_H / 2 };
const RING_RADIUS = 236;
const CORE_RADIUS = 26;
const ZONE_COUNT = 5;
const NOTE_APPROACH = 1.85;
const ZONE_GRACE = 0.07;
const ZONE_SETTLE = 0.09;
const LEAD_IN = 2.6;
const MAPPED_LEAD = 1.95;
const ROUND_SECONDS = 60;
const BEATMAP_VERSION = 9;
const HUMAN_REACTION = 0.18;
const ZONE_MOVE_TIME = 0.1;
const PRESS_BUFFER = 0.07;
const TAP_NOTE_GAP = 0.16;
const PHONE_TAP_WINDOW = 0.2;
const PHONE_MISS_GRACE = 0.26;
const TAU = Math.PI * 2;
const MAX_SECTOR = TAU * 0.46;
const ZONE_PATTERN = [0, 1, 2, 3, 4, 3, 2, 1];
const GENTLE_ZONES = [1, 2, 3];
const MEDIUM_ZONES = [0, 2, 1, 3, 4];
const HARD_ZONES = [0, 2, 4, 3, 1];
const TAP_MEDIUM_ZONES = [0, 4, 2, 1, 3];
const TAP_HARD_ZONES = [0, 4, 1, 3, 2];
const ARCADE_IDLE_CLOSE_MS = 30_000;
const SLIDE_GRACE = 0.45;

const PILOTS = [
  {
    name: 'Blue', slug: 'blue', color: '#8fe3ff', rgb: '91, 207, 250',
    keys: ['A', 'D'], codes: ['KeyA', 'KeyD'],
  },
  {
    name: 'Pink', slug: 'pink', color: '#ffb6cc', rgb: '245, 169, 184',
    keys: ['←', '→'], codes: ['ArrowLeft', 'ArrowRight'],
  },
  {
    name: 'Mint', slug: 'mint', color: '#8ff0d0', rgb: '143, 240, 208',
    keys: ['F', 'G'], codes: ['KeyF', 'KeyG'],
  },
  {
    name: 'Lavender', slug: 'lavender', color: '#c9b6ff', rgb: '201, 182, 255',
    keys: ['J', 'L'], codes: ['KeyJ', 'KeyL'],
  },
];

function hslToRgb(hue, saturation, lightness) {
  const h = ((hue % 360) + 360) % 360 / 360;
  const s = clamp(saturation, 0, 1);
  const l = clamp(lightness, 0, 1);
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const channel = (value) => {
    let t = value;
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [
    Math.round(channel(h + 1 / 3) * 255),
    Math.round(channel(h) * 255),
    Math.round(channel(h - 1 / 3) * 255),
  ];
}

function remoteColor(index) {
  const [r, g, b] = hslToRgb((index * 67 + 185) % 360, 0.72, 0.72);
  return { color: `rgb(${r} ${g} ${b})`, rgb: `${r}, ${g}, ${b}` };
}

const players = PILOTS.map((pilot, index) => ({
  ...pilot,
  index,
  base: -Math.PI / 2,
  zoneAngles: [],
  zoneStep: TAU / ZONE_COUNT,
  zone: 2,
  zoneMovedAt: -Infinity,
  chartZoneCursor: index % ZONE_PATTERN.length,
  chartLastTime: -Infinity,
  chartLastZone: 2,
  joined: false,
  online: true,
  remote: false,
  lastJudge: null,
  score: 0,
  combo: 0,
}));

const keyToMove = new Map();
players.forEach((player) => {
  player.codes.forEach((code, index) => {
    keyToMove.set(code, { pilot: player.index, delta: index === 0 ? -1 : 1 });
  });
});

function layoutPlayers() {
  const active = players.filter((player) => player.joined);
  const total = active.length;
  if (total === 0) return;

  const slotWidth = TAU / total;
  const width = Math.min(slotWidth, MAX_SECTOR);
  const padding = width * 0.035;

  active.forEach((player, order) => {
    const base = -Math.PI / 2 + order * slotWidth;
    const sectorStart = base - width / 2;
    const innerStart = sectorStart + padding;
    const usable = Math.max(0.02, width - padding * 2);
    const step = usable / ZONE_COUNT;
    const angles = Array.from({ length: ZONE_COUNT }, (_, index) => innerStart + (index + 0.5) * step);

    // Keep the bar running screen-left to screen-right where the sector allows it.
    if (Math.cos(innerStart + usable) < Math.cos(innerStart)) angles.reverse();

    player.sectorStart = sectorStart;
    player.sectorWidth = width;
    player.base = base;
    player.zoneAngles = angles;
    player.zoneStep = step;
  });
}

const state = {
  open: false,
  phase: 'ready',
  mode: 'practice',
  sourceKey: 'practice',
  sourceTitle: 'Practice',
  sourceRoomCode: '',
  sourceProvider: '',
  sourcePlaying: true,
  sourceDuration: 0,
  beatmap: null,
  beatmapKey: '',
  beatmapState: 'idle',
  beatmapError: '',
  beatmapAbort: null,
  mapped: false,
  sourceSeed: 0,
  bpmFallback: 120,
  bpm: 120,
  beatPhase: 0,
  spb: 0.5,
  nextBeat: 0,
  chartPlayerCursor: 0,
  roundStart: 0,
  roundEnd: 0,
  musicTime: 0,
  practiceTime: 0,
  waiting: false,
  notes: [],
  effects: [],
  stars: [],
  taps: [],
  tapBpm: null,
  tapPhase: null,
  chartOffset: 0,
  autoStartPending: false,
  autoNextAt: 0,
  lastActivityAt: 0,
  winner: null,
  draw: false,
  endReason: '',
  last: 0,
  raf: 0,
  readyPollAt: 0,
  previousFocus: null,
};

let konamiBuffer = [];
let arcadeSocket = null;
let arcadeCode = '';
let lastArcadeStateAt = 0;

const arcade = document.createElement('div');
arcade.className = 'arcade';
arcade.id = 'arcade';
arcade.hidden = true;
arcade.innerHTML = `
  <div class="arcade-shell" role="dialog" aria-modal="true" aria-labelledby="arcade-title" tabindex="-1">
    <header class="arcade-head">
      <div class="arcade-heading">
        <p class="arcade-kicker"><span class="arcade-kicker-line"></span> Katebox arcade</p>
        <h2 id="arcade-title">Asteroid <em>beat.</em></h2>
      </div>
      <button class="arcade-close" id="arcade-close" type="button" aria-label="Close the arcade">
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
      </button>
    </header>

    <div class="arcade-court" id="arcade-court">
      <canvas id="arcade-canvas" width="1200" height="675" role="img" aria-label="Music-synced rhythm arena"></canvas>
      <div class="arcade-overlay" id="arcade-overlay">
        <p class="arcade-overlay-kicker" id="arcade-overlay-kicker">0–4 local · unlimited phones</p>
        <h3 id="arcade-overlay-title">Match the zone.</h3>
        <p class="arcade-overlay-copy" id="arcade-overlay-copy">Notes ride the beat from the center. Steer your ship into the matching zone — left, centre or right — before they land.</p>

        <div class="beat-sync" id="beat-sync">
          <button class="beat-tap" id="beat-tap" type="button"><kbd>T</kbd> Tap the beat</button>
          <span class="beat-bpm" id="beat-bpm">BPM 120</span>
        </div>
        <p class="beat-source" id="beat-source">Practice mode · no track playing</p>

        <button class="btn btn-primary" id="arcade-start" type="button">Start round</button>
        <p class="arcade-overlay-small" id="arcade-overlay-small">A/D · ←/→ · F/G · J/L to steer · P pause</p>
      </div>
    </div>

    <div class="asteroid-roster" id="arcade-roster" aria-label="Pilots"></div>

    <div class="arcade-join" id="arcade-join" hidden>
      <div class="arcade-join-qr" id="arcade-join-qr" aria-hidden="true"></div>
      <div class="arcade-join-copy">
        <p class="arcade-join-kicker">Join on your phone</p>
        <code class="arcade-join-url" id="arcade-join-url">/play/……</code>
        <p class="arcade-join-hint" id="arcade-join-hint">Swipe to steer · unlimited players</p>
      </div>
      <button class="beat-tap" id="arcade-join-copy" type="button">Copy link</button>
    </div>

    <div class="arcade-tip" id="arcade-tip">Be in the matching zone · scan to join from a phone</div>

    <p class="sr-only" id="arcade-status" aria-live="polite"></p>
  </div>
`;
document.body.append(arcade);

const el = {
  arcade,
  shell: arcade.querySelector('.arcade-shell'),
  close: arcade.querySelector('#arcade-close'),
  start: arcade.querySelector('#arcade-start'),
  canvas: arcade.querySelector('#arcade-canvas'),
  overlay: arcade.querySelector('#arcade-overlay'),
  overlayKicker: arcade.querySelector('#arcade-overlay-kicker'),
  overlayTitle: arcade.querySelector('#arcade-overlay-title'),
  overlayCopy: arcade.querySelector('#arcade-overlay-copy'),
  overlaySmall: arcade.querySelector('#arcade-overlay-small'),
  sync: arcade.querySelector('#beat-sync'),
  tap: arcade.querySelector('#beat-tap'),
  bpm: arcade.querySelector('#beat-bpm'),
  source: arcade.querySelector('#beat-source'),
  tip: arcade.querySelector('#arcade-tip'),
  roster: arcade.querySelector('#arcade-roster'),
  join: arcade.querySelector('#arcade-join'),
  joinQr: arcade.querySelector('#arcade-join-qr'),
  joinUrl: arcade.querySelector('#arcade-join-url'),
  joinHint: arcade.querySelector('#arcade-join-hint'),
  joinCopy: arcade.querySelector('#arcade-join-copy'),
  status: arcade.querySelector('#arcade-status'),
};

const ctx = el.canvas.getContext('2d');

function isTextTarget(target) {
  return target instanceof Element
    && Boolean(target.closest('input, textarea, select, [contenteditable="true"]'));
}

function announce(message) {
  if (el.status) el.status.textContent = message;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[character]));
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function humanZone(desired, lastZone, lastTime, time) {
  if (!Number.isFinite(lastTime)) return desired;
  const available = Math.max(0, time - lastTime);
  const maxSteps = Math.max(
    0,
    Math.floor((available - HUMAN_REACTION - PRESS_BUFFER) / ZONE_MOVE_TIME),
  );
  const delta = desired - lastZone;
  if (Math.abs(delta) <= maxSteps) return desired;
  return clamp(lastZone + Math.sign(delta) * maxSteps, 0, ZONE_COUNT - 1);
}

function hashString(value) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function random() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function readSource() {
  const media = window.KateboxMedia?.getState?.();
  if (media?.hasTrack) {
    return {
      mode: 'room',
      key: media.key,
      roomCode: media.roomCode || '',
      provider: media.provider || '',
      title: media.title,
      playing: Boolean(media.playing),
      time: Number(media.time) || 0,
      duration: Number(media.duration) || 0,
    };
  }
  const roomCode = media?.roomCode || '';
  if (roomCode) {
    // A room with no track is not practice mode. Stay on the host screen and
    // wait for the room to start something; never invent a 120 BPM chart.
    return {
      mode: 'room',
      key: `room:${roomCode}:idle`,
      roomCode,
      provider: '',
      title: 'Waiting for a track',
      playing: false,
      time: 0,
      duration: 0,
      idle: true,
    };
  }
  return {
    mode: 'practice',
    key: 'practice',
    roomCode: '',
    provider: '',
    title: 'Practice',
    playing: true,
    time: 0,
    duration: 0,
  };
}

function fallbackBpm(key) {
  if (key === 'practice') return 120;
  return 96 + (hashString(key) % 45);
}

const chartCache = new Map();

function sourceLabel() {
  if (state.mode === 'practice') return 'Practice mode · 120 BPM';
  if (state.mode === 'room' && state.sourceTitle === 'Waiting for a track') return 'Waiting for a track';
  if (!state.sourcePlaying) return 'Music paused · start the room track, then reopen';
  if (state.beatmapState === 'loading') return `Reading the beat · ${state.sourceTitle}`;
  if (state.beatmapState === 'ready' && state.beatmap) return `Mapped · ${state.sourceTitle}`;
  if (state.beatmapState === 'unsupported') return `Estimated chart · SoundCloud-only mapping · ${state.sourceTitle}`;
  if (state.beatmapState === 'failed') return `Estimated chart · tap T to sync · ${state.sourceTitle}`;
  return `Track · ${state.sourceTitle}`;
}

function refreshReadyUI() {
  if (state.phase !== 'ready' || !el.overlay) return;

  const idle = state.mode === 'room' && state.sourceTitle === 'Waiting for a track';
  const loading = state.mode === 'room' && state.beatmapState === 'loading';
  const mapped = state.mode === 'room' && state.beatmapState === 'ready' && Boolean(state.beatmap);
  const failed = state.mode === 'room' && state.beatmapState === 'failed';
  const unsupported = state.mode === 'room' && state.beatmapState === 'unsupported';
  const canPlay = state.mode === 'practice' || state.sourcePlaying;
  const hasPlayers = players.some((player) => player.joined);

  el.overlayKicker.textContent = idle
    ? 'Waiting for a track'
    : loading
      ? 'Building beatmap'
      : '0–4 local · unlimited phones';
  el.overlayTitle.textContent = idle
    ? 'No track yet.'
    : loading
      ? 'Reading the track.'
      : hasPlayers ? 'Match the zone.' : 'Waiting for a pilot.';
  el.overlayCopy.textContent = idle
    ? 'Add a song to the room. The arcade will start reading it automatically.'
    : loading
      ? 'Listening for the beat and placing notes on the hits. The first read takes a few seconds.'
      : !hasPlayers
        ? 'Press A/D, ←/→, F/G or J/L on this keyboard, or scan the code to join from a phone. The host can just watch.'
        : mapped
          ? 'Mapped to the track — notes land on the analysed hits. Each pilot has five zones: far left, left, centre, right and far right.'
          : unsupported
            ? 'Mapped charts are SoundCloud-only for now. YouTube tracks use the estimated beat grid — tap T to sync.'
            : failed
              ? 'This track could not be mapped, so notes follow an estimated beat grid. Tap T to sync.'
              : !state.sourcePlaying && state.mode === 'room'
                ? 'The room track is paused. Start it in the room, then come back.'
                : 'Notes ride the beat from the center. Steer your ship across five zones and be in the matching one before they land.';

  el.start.disabled = !canPlay || loading || idle || !hasPlayers;
  el.start.textContent = idle
    ? 'Waiting for a track'
    : loading
      ? 'Reading the track…'
      : hasPlayers ? 'Start round' : 'Join a pilot';
  el.overlaySmall.textContent = idle
    ? 'The arcade stays open for the next room track'
    : loading
      ? 'The first read can take a few seconds'
      : 'A/D · ←/→ · F/G · J/L to steer · P pause';

  el.sync.hidden = !(state.mode === 'room' && state.sourcePlaying && !loading);
  el.source.hidden = false;
  el.source.textContent = sourceLabel();
  el.source.title = state.mode === 'room'
    && (state.beatmapState === 'failed' || state.beatmapState === 'unsupported')
    && state.beatmapError
    ? `Beatmap unavailable: ${state.beatmapError}`
    : '';
  updateBpmText();
}

function requestBeatmap(source) {
  if (state.phase !== 'ready' || state.mode !== 'room') return;
  if (source.provider !== 'soundcloud') {
    state.beatmapKey = source.key;
    state.beatmapState = 'unsupported';
    state.beatmapError = 'Mapped charts are currently SoundCloud-only';
    refreshReadyUI();
    return;
  }
  if (!source.roomCode) {
    state.beatmapKey = source.key;
    state.beatmapState = 'failed';
    state.beatmapError = 'no-room';
    refreshReadyUI();
    return;
  }

  const cached = chartCache.get(source.key);
  if (cached) {
    state.beatmap = cached;
    state.beatmapKey = source.key;
    state.beatmapState = 'ready';
    state.beatmapError = '';
    refreshReadyUI();
    return;
  }

  if (state.beatmapKey === source.key && state.beatmapState === 'loading') return;

  state.beatmapAbort?.abort();
  const controller = new AbortController();
  state.beatmapAbort = controller;
  state.beatmapKey = source.key;
  state.beatmapState = 'loading';
  state.beatmapError = '';
  refreshReadyUI();

  const timeout = setTimeout(() => controller.abort(), 30_000);
  const url = `/api/beatmap?code=${encodeURIComponent(source.roomCode)}&key=${encodeURIComponent(source.key)}&v=${BEATMAP_VERSION}`;

  fetch(url, { signal: controller.signal, headers: { accept: 'application/json' } })
    .then(async (response) => {
      if (!response.ok) {
        let message = 'Beatmap unavailable';
        try {
          const body = await response.json();
          message = body?.message || body?.error || message;
        } catch {
          // Keep the generic message.
        }
        throw new Error(message);
      }
      return response.json();
    })
    .then((chart) => {
      if (state.beatmapAbort !== controller) return;
      if (!chart || chart.key !== source.key || !Array.isArray(chart.onsets) || chart.onsets.length === 0) {
        throw new Error('The beatmap was empty');
      }
      chartCache.set(source.key, chart);
      if (chartCache.size > 12) chartCache.delete(chartCache.keys().next().value);
      if (state.sourceKey !== source.key) return;
      state.beatmap = chart;
      state.beatmapKey = source.key;
      state.beatmapState = 'ready';
      state.beatmapError = '';
      refreshReadyUI();
      const holdCount = chart.onsets.filter((onset) => Number(onset?.[6]) > 0).length;
      announce(`Beatmap ready: ${chart.onsets.length} hits${holdCount > 0 ? `, ${holdCount} holds` : ''}.`);
    })
    .catch((error) => {
      if (state.beatmapAbort !== controller || state.sourceKey !== source.key) return;
      state.beatmapState = 'failed';
      state.beatmapError = String(error?.message || 'unavailable');
      refreshReadyUI();
      announce('Could not map this track. Using the estimated beat grid — tap T to sync.');
    })
    .finally(() => {
      clearTimeout(timeout);
      if (state.beatmapAbort === controller) state.beatmapAbort = null;
    });
}

function chartValueAt(chart, field, time, fallback = 0.5) {
  const timeline = Array.isArray(chart?.[field]) ? chart[field] : [];
  if (timeline.length === 0) return fallback;
  if (time <= timeline[0][0]) return clamp(Number(timeline[0][1]) || 0, 0, 1);
  const last = timeline[timeline.length - 1];
  if (time >= last[0]) return clamp(Number(last[1]) || 0, 0, 1);

  let low = 0;
  let high = timeline.length - 1;
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if (timeline[mid][0] <= time) low = mid;
    else high = mid;
  }
  const [startTime, startLevel] = timeline[low];
  const [endTime, endLevel] = timeline[high];
  const span = endTime - startTime;
  const blend = span > 0 ? (time - startTime) / span : 0;
  return clamp(startLevel + (endLevel - startLevel) * blend, 0, 1);
}

function chartEnergyAt(chart, time) {
  return chartValueAt(chart, 'energy', time, 0.5);
}

function chartIntensityAt(chart, time) {
  return chartValueAt(chart, 'intensity', time, chartEnergyAt(chart, time));
}

function chartDensityAt(chart, time) {
  return chartValueAt(chart, 'density', time, 0.5);
}

function chartSectionAt(chart, time) {
  const sections = Array.isArray(chart?.sections) ? chart.sections : [];
  for (const section of sections) {
    if (time >= section.start && time < section.end) return section;
  }
  return sections.length ? sections[sections.length - 1] : null;
}

function zonesForHit(event, drive, tapMode) {
  switch (event.drumClass) {
    case 1: // kick — centre weight
      return [2, 1, 3, 2, 1, 3];
    case 2: // snare — body and edges
      return [1, 3, 0, 4, 1, 3];
    case 3: // hats — edges keep the kit readable
      return [0, 4, 1, 3, 0, 4];
    case 4: // toms
      return [3, 1, 4, 0, 2];
    case 5: // cymbals / ride
      return [0, 4, 3, 1];
    default:
      if (drive > 0.75) return tapMode ? TAP_HARD_ZONES : HARD_ZONES;
      if (drive > 0.45) return tapMode ? TAP_MEDIUM_ZONES : MEDIUM_ZONES;
      return GENTLE_ZONES;
  }
}

function buildSlideZones(start, direction, duration) {
  if (!direction) return null;
  // Keep slides away from the two outermost lanes. On phones those lanes sit
  // at the screen edge, where a horizontal drag can collide with the OS back
  // gesture.
  const minZone = 1;
  const maxZone = ZONE_COUNT - 2;
  const origin = clamp(start, minZone, maxZone);
  let dir = direction;
  if ((origin <= minZone && dir < 0) || (origin >= maxZone && dir > 0)) dir = -dir;
  const zones = [origin];
  const segments = duration >= 1.3 ? 4 : 3;
  let current = origin;
  for (let i = 0; i < segments; i += 1) {
    const step = i === segments - 1 ? -dir : dir;
    let next = clamp(current + step, minZone, maxZone);
    if (next === current) next = clamp(current - step, minZone, maxZone);
    if (next === current) break;
    zones.push(next);
    current = next;
  }
  // Finish with a short vertical segment so the last motion is a hold, not a
  // sideways swipe near an edge.
  if (zones.length >= 2 && zones[zones.length - 1] !== zones[zones.length - 2]) {
    zones.push(zones[zones.length - 1]);
  }
  return zones.length >= 2 ? zones : null;
}

function buildMappedNotes(chart, windowStart, windowEnd, fromTime = windowStart + MAPPED_LEAD) {
  const joined = players.filter((player) => player.joined);
  if (!joined.length || !chart || !Array.isArray(chart.onsets)) return [];

  const lower = Math.max(windowStart + MAPPED_LEAD, fromTime);
  if (lower >= windowEnd) return [];

  const beats = Array.isArray(chart.beats) ? chart.beats : [];
  const events = [];

  for (const onset of chart.onsets) {
    if (!Array.isArray(onset)) continue;
    const time = Number(onset[0]);
    const strength = Number(onset[1]);
    if (!Number.isFinite(time) || !Number.isFinite(strength)) continue;
    if (time < lower || time > windowEnd) continue;

    const lowBand = Number(onset[2]) || 0;
    const highBand = Number(onset[3]) || 0;
    const holdDuration = Math.max(0, Math.min(2.5, Number(onset[6]) || 0));
    const slide = Math.sign(Number(onset[7]) || 0);
    const drumClass = Math.max(0, Math.min(6, Math.round(Number(onset[4]) || 0)));
    const percussive = Number.isFinite(Number(onset[5]))
      ? clamp(Number(onset[5]), 0, 1)
      : (drumClass ? 1 : (lowBand > 0.2 || highBand > 0.2 ? 0.6 : 0));

    // Keep strong harmonic accents, but don't turn every chord change into a
    // note. Drum-model hits always survive this filter.
    if (strength < 0.045 && drumClass === 0 && percussive < 0.35) continue;

    const section = chartSectionAt(chart, time);
    const intensity = clamp(
      chartIntensityAt(chart, time) * 0.7
        + (section?.level ?? 0.5) * 0.2
        + (section?.density ?? 0.5) * 0.1,
      0, 1,
    );

    events.push({
      time,
      strength,
      drumClass,
      percussive,
      level: intensity,
      sectionLevel: section?.level ?? 0.5,
      sectionDensity: section?.density ?? 0.5,
      sectionLabel: section?.label || 'verse',
      duration: holdDuration >= 0.4 ? holdDuration : 0,
      slide: holdDuration >= 0.4 ? slide : 0,
      fill: false,
    });
  }

  events.sort((a, b) => a.time - b.time);

  // Fill long gaps with the beat grid, but only in sparse passages. Dense
  // sections already have plenty of drum events; adding grid notes there
  // would flatten the contrast between verse and drop.
  const filled = [];
  let previous = lower;
  for (const event of events) {
    if (event.time - previous > 1.0 && event.sectionDensity < 0.55) {
      for (const time of beats) {
        if (time > previous + 0.2 && time < event.time - 0.2) {
          const level = chartIntensityAt(chart, time);
          if (level >= 0.62) continue;
          filled.push({
            time,
            strength: 0.08,
            drumClass: 0,
            percussive: 0.3,
            level,
            sectionLevel: event.sectionLevel,
            sectionDensity: event.sectionDensity,
            sectionLabel: event.sectionLabel,
            fill: true,
          });
        }
      }
    }
    filled.push(event);
    previous = event.time;
  }
  if (windowEnd - previous > 1.0) {
    for (const time of beats) {
      if (time > previous + 0.2 && time < windowEnd - 0.2) {
        const level = chartIntensityAt(chart, time);
        if (level >= 0.62) continue;
        filled.push({
          time,
          strength: 0.08,
          drumClass: 0,
          percussive: 0.3,
          level,
          sectionLevel: 0.5,
          sectionDensity: 0.4,
          sectionLabel: 'verse',
          fill: true,
        });
      }
    }
  }

  if (filled.length === 0) {
    for (const time of beats) {
      if (time >= lower && time <= windowEnd) {
        filled.push({
          time,
          strength: 0.08,
          drumClass: 0,
          percussive: 0.3,
          level: chartIntensityAt(chart, time),
          sectionLevel: 0.5,
          sectionDensity: 0.4,
          sectionLabel: 'verse',
          fill: true,
        });
      }
    }
  }

  filled.sort((a, b) => a.time - b.time);

  // Pick density from the actual section, not just a smooth loudness curve.
  // A quiet intro stays sparse even if the master is compressed, while a
  // chorus can reach eighth-note density without becoming unreadable.
  const selected = [];
  for (const event of filled) {
    const labelDrive = event.sectionLabel === 'peak'
      ? 0.86
      : event.sectionLabel === 'groove'
        ? 0.68
        : event.sectionLabel === 'build'
          ? 0.56
          : event.sectionLabel === 'break' || event.sectionLabel === 'intro' || event.sectionLabel === 'outro'
            ? 0.26
            : 0.44;
    const drive = Math.max(
      event.level,
      labelDrive,
      event.sectionLevel * 0.6 + event.sectionDensity * 0.4,
    );
    const gap = event.fill
      ? (event.sectionLabel === 'break' || event.sectionLabel === 'intro' || event.sectionLabel === 'outro' ? 0.9 : 0.72)
      : drive < 0.28
        ? 0.8
        : drive < 0.42
          ? 0.6
          : drive < 0.58
            ? 0.44
            : drive < 0.74
              ? 0.34
              : 0.24;

    if (selected.length && event.time - selected[selected.length - 1].time < gap) continue;
    if (event.fill) {
      if (event.level >= 0.62) continue;
    } else if (event.drumClass === 0) {
      if (event.strength < 0.3) continue;
      if (event.sectionLabel === 'break' && event.strength < 0.5) continue;
    }
    selected.push(event);
  }

  // Holds are sparse and musical. Keep them even when the normal density
  // filter would skip that instant; if a nearby normal note already exists,
  // turn that note into the hold instead of stacking two notes.
  for (const hold of filled) {
    if (!hold.duration || selected.includes(hold)) continue;
    const conflict = selected.find((event) => Math.abs(event.time - hold.time) < 0.16);
    if (conflict) {
      if (!conflict.duration || hold.duration > conflict.duration) {
        conflict.duration = hold.duration;
        conflict.slide = hold.slide || 0;
      }
      continue;
    }
    selected.push(hold);
  }
  selected.sort((a, b) => a.time - b.time);

  const lastTime = new Map();
  const lastZone = new Map();
  const busyUntil = new Map();
  const zoneCursor = new Map(joined.map((player) => [player.index, player.index % 8]));
  const notes = [];
  let cursor = 0;

  for (const event of selected) {
    const labelDrive = event.sectionLabel === 'peak'
      ? 0.86
      : event.sectionLabel === 'groove'
        ? 0.68
        : event.sectionLabel === 'build'
          ? 0.56
          : event.sectionLabel === 'break' || event.sectionLabel === 'intro' || event.sectionLabel === 'outro'
            ? 0.26
            : 0.44;
    const drive = Math.max(
      event.level,
      labelDrive,
      event.sectionLevel * 0.6 + event.sectionDensity * 0.4,
    );
    const peak = event.sectionLabel === 'peak' || drive > 0.86;
    const chord = joined.length > 1 && peak ? (drive > 0.93 && joined.length > 2 ? 3 : 2) : 1;
    const playerGap = drive > 0.75
      ? (joined.length <= 2 ? 0.34 : 0.24)
      : drive > 0.45
        ? 0.32
        : 0.42;
    let assigned = 0;

    for (let attempt = 0; attempt < joined.length && assigned < chord; attempt += 1) {
      const player = joined[(cursor + attempt) % joined.length];
      const previousTime = lastTime.get(player.index) ?? -Infinity;
      if (event.time < (busyUntil.get(player.index) ?? -Infinity)) continue;
      const tapMode = player.inputMode === 'tap';
      const neededGap = tapMode ? (drive > 0.7 ? TAP_NOTE_GAP : 0.22) : playerGap;
      if (event.time - previousTime < neededGap) continue;

      const pattern = zonesForHit(event, drive, tapMode);
      const zoneIndex = zoneCursor.get(player.index) ?? 0;
      const previousZone = lastZone.get(player.index) ?? 2;
      let zone = pattern[zoneIndex % pattern.length];
      let nextCursor = (zoneIndex + 1) % 8;
      if (zone === previousZone && pattern.length > 1) {
        const alternate = pattern[nextCursor % pattern.length];
        if (alternate !== previousZone) {
          zone = alternate;
          nextCursor = (nextCursor + 1) % 8;
        }
      }
      if (!tapMode) zone = humanZone(zone, previousZone, previousTime, event.time);
      if (event.slide && event.duration > 0.2) {
        zone = clamp(zone, 1, ZONE_COUNT - 2);
      }
      const slideZones = event.slide && event.duration > 0.2
        ? buildSlideZones(zone, event.slide, event.duration)
        : null;
      zoneCursor.set(player.index, nextCursor);
      lastZone.set(player.index, zone);
      lastTime.set(player.index, event.time);

      if (event.duration > 0.2) {
        // A hold/slide owns this thumb. Leave a little air before and after
        // so two-thumb phone charts do not stack taps around it.
        busyUntil.set(player.index, event.time + event.duration + 0.3);
        for (let i = notes.length - 1; i >= 0; i -= 1) {
          const previous = notes[i];
          if (previous.pilot === player.index
            && !previous.duration
            && previous.time > event.time - 0.35) {
            notes.splice(i, 1);
          }
        }
      }

      notes.push({
        pilot: player.index,
        zone,
        slideZones,
        slideIndex: 0,
        time: event.time,
        duration: event.duration || 0,
        judged: false,
        missed: false,
        fade: 0,
      });
      assigned += 1;
    }

    if (assigned > 0) cursor = (cursor + assigned) % joined.length;
  }

  return fillTapPeakNotes(notes, chart, lower, windowEnd);
}

/**
 * Phone charts can carry denser peaks than slide charts because taps do not
 * need travel time. The drum transcription is bursty (kick+hat clusters,
 * then a gap), so the normal event selection lands around 2 notes/second in
 * a chorus. Top up only tap players in peak/groove/build sections until
 * they reach a comfortable 3 notes/second, filling the largest gaps first.
 */
function fillTapPeakNotes(notes, chart, from, to) {
  const tapPlayers = players.filter((player) => player.joined && player.inputMode === 'tap');
  const sections = Array.isArray(chart?.sections) ? chart.sections : [];
  if (tapPlayers.length === 0 || sections.length === 0) return notes;

  for (const player of tapPlayers) {
    const own = notes
      .filter((note) => note.pilot === player.index)
      .sort((a, b) => a.time - b.time);
    const additions = [];

    for (const section of sections) {
      const rate = section.label === 'peak'
        ? 3
        : section.label === 'groove'
          ? 2.7
          : section.label === 'build'
            ? 2.5
            : 0;
      if (!rate) continue;

      const start = Math.max(section.start, from);
      const end = Math.min(section.end, to);
      if (end - start < 1) continue;

      const inSection = own.filter((note) => note.time >= start && note.time < end);
      const desired = Math.ceil((end - start) * rate);
      let need = desired - inSection.length;
      if (need <= 0) continue;

      const holdGuards = own
        .filter((note) => note.duration > 0.2)
        .map((note) => ({ from: note.time - 0.35, to: note.time + note.duration + 0.3 }));
      const anchors = [];
      if (inSection.length === 0) {
        anchors.push({ time: start, zone: 2 });
        anchors.push({ time: end, zone: 2 });
      } else {
        anchors.push({ time: start, zone: inSection[0].zone });
        for (const note of inSection) anchors.push({ time: note.time, zone: note.zone });
        anchors.push({ time: end, zone: inSection[inSection.length - 1].zone });
      }

      let guard = 0;
      while (need > 0 && guard < 96) {
        guard += 1;
        let bestIndex = -1;
        let bestGap = 0;
        for (let index = 1; index < anchors.length; index += 1) {
          const gap = anchors[index].time - anchors[index - 1].time;
          if (gap <= bestGap) continue;
          const time = anchors[index - 1].time + gap / 2;
          if (gap / 2 < TAP_NOTE_GAP) continue;
          if (holdGuards.some((block) => time > block.from && time < block.to)) continue;
          bestGap = gap;
          bestIndex = index;
        }
        if (bestIndex < 0 || bestGap < 0.3) break;

        const left = anchors[bestIndex - 1];
        const right = anchors[bestIndex];
        const time = left.time + (right.time - left.time) / 2;
        let zone = (left.zone + 2) % ZONE_COUNT;
        if (zone === left.zone) zone = (zone + 1) % ZONE_COUNT;
        additions.push({
          pilot: player.index,
          zone,
          time,
          judged: false,
          missed: false,
          fade: 0,
        });
        anchors.splice(bestIndex, 0, { time, zone });
        need -= 1;
      }
    }

    notes.push(...additions);
  }

  return notes.sort((a, b) => a.time - b.time || a.pilot - b.pilot);
}

function mergeNoteLists(existing, rebuilt) {
  const map = new Map();
  const keyFor = (note) => `${note.pilot}:${Number(note.time).toFixed(2)}`;
  for (const note of existing) map.set(keyFor(note), note);
  for (const note of rebuilt) {
    const key = keyFor(note);
    if (!map.has(key)) map.set(key, note);
  }
  return [...map.values()].sort((a, b) => a.time - b.time || a.pilot - b.pilot);
}

function isLocalHost() {
  return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(location.hostname);
}

function qrSvgFor(value) {
  const qr = qrcode(0, 'M');
  qr.addData(value);
  qr.make();

  const count = qr.getModuleCount();
  const quiet = 4;
  const size = count + quiet * 2;
  let path = '';

  for (let row = 0; row < count; row += 1) {
    for (let col = 0; col < count; col += 1) {
      if (qr.isDark(row, col)) path += `M${col + quiet} ${row + quiet}h1v1h-1z`;
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" aria-hidden="true"><rect width="${size}" height="${size}" fill="#ffffff"/><path d="${path}" fill="#10121a"/></svg>`;
}

function renderJoinPanel(code) {
  if (!el.join) return;
  if (state.sourceRoomCode) {
    el.join.hidden = true;
    if (el.tip) el.tip.textContent = 'Join from the room’s Play button · no code needed';
    return;
  }
  const url = `${location.origin}/play/${code}`;
  el.join.hidden = false;
  if (el.tip) el.tip.textContent = 'Be in the matching zone · scan to join from a phone';
  el.joinUrl.textContent = `/play/${code}`;
  el.joinUrl.title = url;
  el.joinQr.innerHTML = qrSvgFor(url);
  el.joinHint.textContent = isLocalHost()
    ? 'Phones need your network or public address'
    : 'Swipe to steer · unlimited players';
}

function rebuildMappedFuture() {
  if (!state.mapped || state.phase !== 'playing' || !state.beatmap) return;
  const current = currentTime();
  const keepUntil = current + 0.4;
  state.notes = state.notes.filter((note) => note.time <= keepUntil || note.judged || note.missed);
  state.notes = state.notes.concat(buildMappedNotes(
    state.beatmap,
    state.roundStart,
    state.roundEnd,
    current + MAPPED_LEAD,
  ));
}

function addRemotePlayer(payload) {
  const id = typeof payload?.id === 'string' ? payload.id : '';
  if (!id) return;

  let player = players.find((entry) => entry.remote && entry.id === id);
  const comingOnline = !player || !player.online;

  if (!player) {
    const colorIndex = Number.isFinite(payload.colorIndex)
      ? payload.colorIndex
      : players.filter((entry) => entry.remote).length;
    const color = remoteColor(colorIndex);

    player = {
      name: payload.name || 'Player',
      slug: 'remote',
      color: color.color,
      rgb: color.rgb,
      keys: [],
      codes: [],
      base: 0,
      zoneAngles: [],
      zoneStep: TAU / ZONE_COUNT,
      index: players.length,
      zone: 2,
      zoneMovedAt: -Infinity,
      chartZoneCursor: players.length % ZONE_PATTERN.length,
      chartLastTime: -Infinity,
      chartLastZone: 2,
      joined: true,
      online: true,
      remote: true,
      pointerDown: false,
      lastInputSeq: 0,
      inputMode: payload.mode === 'tap' ? 'tap' : 'slide',
      lastJudge: null,
      score: 0,
      combo: 0,
      id,
    };
    players.push(player);
  } else {
    const previousMode = player.inputMode;
    player.name = payload.name || player.name;
    player.online = true;
    player.joined = true;
    player.inputMode = payload.mode === 'tap' ? 'tap' : 'slide';
    if (previousMode !== player.inputMode && state.mapped && state.phase === 'playing') {
      rebuildMappedFuture();
    }
    if (comingOnline) {
      player.zone = 2;
      player.zoneMovedAt = -Infinity;
      player.chartZoneCursor = player.index % ZONE_PATTERN.length;
      player.chartLastTime = -Infinity;
      player.chartLastZone = 2;
      player.combo = 0;
    }
  }

  if (comingOnline) rebuildMappedFuture();
  layoutPlayers();
  renderRoster();
  if (state.phase === 'ready') refreshReadyUI();
  announce(`${player.name} joined from a phone.`);
  sendArcadeState(true);
}

function markRemotePlayer(id, connected) {
  const player = players.find((entry) => entry.remote && entry.id === id);
  if (!player) return;

  if (connected) {
    if (!player.online) addRemotePlayer({ id, name: player.name, connected: true });
    return;
  }

  if (player.online) {
    player.online = false;
    player.joined = false;
    player.combo = 0;
    player.pointerDown = false;
    layoutPlayers();
    renderRoster();
    if (state.phase === 'ready') refreshReadyUI();
    announce(`${player.name} disconnected.`);
    sendArcadeState(true);
  }
}

function sendArcadeState(force = false) {
  if (!arcadeSocket || !arcadeCode) return;
  const now = performance.now();
  if (!force && now - lastArcadeStateAt < 120) return;

  const remotes = players.filter((player) => player.remote);
  if (remotes.length === 0) return;

  lastArcadeStateAt = now;
  const current = currentTime();
  const firstActive = players.find((entry) => entry.joined);
  const nextByPilot = new Map();
  if (state.phase === 'playing') {
    for (const note of state.notes) {
      if (note.judged || note.missed || note.ignored) continue;
      if (note.time < current - 0.05) continue;
      const previous = nextByPilot.get(note.pilot);
      if (!previous || note.time < previous.time) nextByPilot.set(note.pilot, note);
    }
  }

  const payload = {
    phase: state.phase,
    title: state.mode === 'practice' ? 'Practice' : state.sourceTitle,
    beatmapState: state.beatmapState,
    sourcePlaying: state.sourcePlaying,
    sourceIdle: state.mode === 'room' && state.sourceTitle === 'Waiting for a track',
    wrap: false,
    players: remotes.map((player) => {
      const next = player.joined ? nextByPilot.get(player.index) : null;
      const tapNotes = player.inputMode === 'tap' && state.phase === 'playing'
        ? state.notes
            .filter((note) => note.pilot === player.index
              && !note.missed && !note.ignored
              && ((!note.judged && note.time >= current - 0.05 && note.time <= current + 2.25)
                || note.holdActive))
            .sort((a, b) => a.time - b.time)
            .slice(0, 10)
            .map((note) => ({
              key: note.time,
              zone: note.zone,
              in: Math.max(0, note.time - current),
              duration: note.duration || 0,
              slideZones: Array.isArray(note.slideZones) ? note.slideZones : null,
              active: Boolean(note.holdActive),
              left: note.holdActive ? Math.max(0, note.holdEnd - current) : 0,
            }))
        : [];
      return {
        id: player.id,
        name: player.name,
        zone: player.zone,
        score: player.score,
        combo: player.combo,
        online: player.online,
        mode: player.inputMode,
        canStart: state.phase === 'ready'
          && firstActive?.id === player.id
          && !state.beatmapState.includes('loading')
          && (state.mode === 'practice' || state.sourcePlaying),
        seq: player.lastInputSeq || 0,
        notes: tapNotes,
        next: next ? {
          zone: next.zone,
          slideZones: Array.isArray(next.slideZones) ? next.slideZones : null,
          in: Math.max(0, next.time - current),
        } : null,
        judge: player.lastJudge && current - player.lastJudge.at < 1.1 ? player.lastJudge : null,
      };
    }),
  };
  arcadeSocket.emit('arcade:state', payload);
}

function connectArcadeSocket() {
  if (arcadeSocket || typeof window.io !== 'function') return;

  const socket = window.io({ forceNew: true });
  arcadeSocket = socket;

  socket.on('connect', () => {
    socket.emit('arcade:host', { code: state.sourceRoomCode || '' }, (response) => {
      if (!response?.ok) {
        el.join.hidden = true;
        return;
      }
      arcadeCode = response.code;
      renderJoinPanel(response.code);
      sendArcadeState(true);
    });
  });

  socket.on('arcade:controller', (payload) => {
    if (!payload?.id) return;
    if (payload.connected) {
      noteArcadeActivity();
      addRemotePlayer(payload);
    } else {
      markRemotePlayer(payload.id, false);
    }
  });

  socket.on('arcade:input', (payload) => {
    const player = players.find((entry) => entry.remote && entry.id === payload?.id);
    if (!player || !player.joined) return;
    noteArcadeActivity();
    const direction = payload.direction === -1 ? -1 : payload.direction === 1 ? 1 : 0;
    const seq = Number(payload.seq) || 0;
    if (seq) player.lastInputSeq = Math.max(player.lastInputSeq || 0, seq);
    if (!direction || state.phase === 'over') return;
    if (state.phase === 'ready') startFromInput();
    movePilot(player.index, direction);
  });

  socket.on('arcade:pointer', (payload) => {
    const player = players.find((entry) => entry.remote && entry.id === payload?.id);
    if (!player || !player.joined) return;
    const zone = Number(payload.zone);
    if (!Number.isInteger(zone) || zone < 0 || zone > ZONE_COUNT - 1) return;
    noteArcadeActivity();
    player.zone = zone;
    player.pointerDown = Boolean(payload.down);
    player.zoneMovedAt = currentTime();
    sendArcadeState();
  });

  socket.on('arcade:tap', (payload) => {
    const player = players.find((entry) => entry.remote && entry.id === payload?.id);
    if (!player || !player.joined) return;
    noteArcadeActivity();
    const zone = Number(payload.zone);
    if (!Number.isInteger(zone) || zone < 0 || zone > ZONE_COUNT - 1) return;
    const seq = Number(payload.seq) || 0;
    if (seq) player.lastInputSeq = Math.max(player.lastInputSeq || 0, seq);
    if (state.phase === 'ready') {
      startFromInput();
      return;
    }
    if (state.phase !== 'playing') return;
    handleRemoteTap(player, zone);
  });

  socket.on('arcade:start', (payload) => {
    const player = players.find((entry) => entry.remote && entry.id === payload?.id);
    if (!player || !player.joined) return;
    noteArcadeActivity();
    const firstActive = players.find((entry) => entry.joined);
    if (!firstActive || firstActive.id !== player.id) return;
    if (state.phase !== 'ready') return;
    startOrResume();
  });

  socket.on('arcade:closed', () => {
    if (el.joinHint) el.joinHint.textContent = 'Game closed';
  });

  socket.on('disconnect', () => {
    if (!state.open) return;
    if (el.joinHint) el.joinHint.textContent = 'Reconnecting…';
    players.splice(4);
    state.notes = state.notes.filter((note) => note.pilot < 4);
    state.effects = state.effects.filter((effect) => effect.type !== 'judge' || effect.pilot < 4);
    layoutPlayers();
    renderRoster();
  });

  socket.on('connect_error', () => {
    if (el.joinHint) el.joinHint.textContent = 'Could not reach the game server';
  });
}

function closeArcadeSocket() {
  if (arcadeSocket) {
    try {
      arcadeSocket.emit('arcade:close');
    } catch {
      // The socket may already be gone.
    }
    arcadeSocket.disconnect();
  }
  arcadeSocket = null;
  arcadeCode = '';
  lastArcadeStateAt = 0;
  if (el.join) el.join.hidden = true;
}

function renderRoster() {
  const html = players.map((player) => {
    let status;
    if (!player.joined) {
      status = `<span class="pilot-join">${player.remote ? 'offline' : 'join mid-round'}</span>`;
    } else {
      const zones = `<span class="pilot-zones" aria-label="Zone ${player.zone + 1} of ${ZONE_COUNT}">${Array.from({ length: ZONE_COUNT }, (_, zone) => zone)
        .map((zone) => `<i${zone === player.zone ? ' class="is-on"' : ''}></i>`)
        .join('')}</span>`;
      const combo = player.remote
        ? ''
        : `<span class="pilot-combo">${player.combo > 1 ? `x${player.combo}` : ''}</span>`;
      status = `${zones}${combo}<span class="pilot-score">${player.score}</span>`;
    }

    const classes = [
      'pilot',
      player.remote ? 'pilot--remote' : `pilot--${player.slug}`,
      player.joined ? 'is-joined' : 'is-locked',
      player.remote && !player.online ? 'is-offline' : '',
    ].filter(Boolean).join(' ');

    const keys = player.remote
      ? ''
      : `<span class="pilot-keys">${player.keys.map((key) => `<kbd>${key}</kbd>`).join('')}</span>`;
    const title = player.remote ? ' title="Playing from a phone"' : '';

    return `<div class="${classes}" style="--pilot:${player.color};--pilot-rgb:${player.rgb}">
      <span class="pilot-name"${title}><span class="pilot-dot"></span><span class="pilot-label">${escapeHtml(player.name)}</span></span>
      ${keys}
      ${status}
    </div>`;
  }).join('');

  el.roster.innerHTML = html;
}

function resetSession() {
  if (players.length > 4) players.splice(4);
  state.phase = 'ready';
  state.chartPlayerCursor = 0;
  state.autoStartPending = false;
  state.autoNextAt = 0;
  state.notes = [];
  state.effects = [];
  state.taps = [];
  state.tapBpm = null;
  state.tapPhase = null;
  state.waiting = false;
  state.winner = null;
  state.draw = false;
  state.endReason = '';
  state.mapped = false;
  state.beatmap = null;
  state.beatmapKey = '';
  state.beatmapState = 'idle';
  state.beatmapError = '';
  state.chartOffset = 0;
  state.beatmapAbort?.abort();
  state.beatmapAbort = null;

  players.forEach((player, index) => {
    player.joined = false;
    player.score = 0;
    player.combo = 0;
    player.zone = 2;
    player.zoneMovedAt = -Infinity;
    player.chartZoneCursor = index % ZONE_PATTERN.length;
  });

  layoutPlayers();
  renderRoster();
}

function setSource(source) {
  const changed = state.mode !== source.mode
    || state.sourceKey !== source.key
    || state.sourcePlaying !== source.playing;

  state.mode = source.mode;
  state.sourceKey = source.key;
  state.sourceRoomCode = source.roomCode || '';
  state.sourceProvider = source.provider || '';
  state.sourceTitle = source.title;
  state.sourcePlaying = source.playing;
  state.sourceDuration = source.duration;
  state.musicTime = source.time;

  if (state.mode === 'practice') {
    state.sourceSeed = hashString('practice');
    state.bpmFallback = 120;
  } else {
    state.sourceSeed = hashString(source.key);
    state.bpmFallback = fallbackBpm(source.key);
  }

  if (state.beatmapKey && state.beatmapKey !== source.key) {
    state.beatmap = null;
    state.beatmapState = 'idle';
    state.beatmapKey = '';
    state.beatmapError = '';
    state.chartOffset = 0;
    state.beatmapAbort?.abort();
    state.beatmapAbort = null;
  }

  if (changed && state.phase === 'ready') {
    state.taps = [];
    state.tapBpm = null;
    state.tapPhase = null;
  }

  if (state.phase === 'ready'
    && source.mode === 'room'
    && source.playing
    && state.beatmapState !== 'ready'
    && state.beatmapState !== 'loading'
    && state.beatmapKey !== source.key) {
    requestBeatmap(source);
  }

  state.bpm = state.tapBpm
    || (state.beatmap?.key === source.key ? state.beatmap.bpm : null)
    || state.bpmFallback;

  if (state.phase === 'ready') refreshReadyUI();
  else updateBpmText();
}

function updateBpmText() {
  if (!el.bpm) return;
  if (state.mode === 'practice') {
    el.bpm.textContent = '120 BPM · practice';
    return;
  }
  if (state.beatmapState === 'loading') {
    el.bpm.textContent = 'BPM — · reading track';
    return;
  }
  if (!state.sourcePlaying) {
    el.bpm.textContent = 'BPM —';
    return;
  }
  if (state.beatmapState === 'ready' && state.beatmap) {
    const mapped = Number(state.beatmap.bpm);
    const offset = state.chartOffset || 0;
    const offsetText = offset
      ? ` · ${offset > 0 ? '+' : ''}${Math.round(offset * 1000)}ms`
      : ' · tap T to sync';
    el.bpm.textContent = Number.isFinite(mapped) && mapped > 0
      ? `BPM ${Math.round(mapped)} · mapped${offsetText}`
      : `Mapped to the track${offsetText}`;
    return;
  }
  const bpm = Math.round(state.tapBpm || state.bpmFallback);
  el.bpm.textContent = state.tapBpm
    ? `BPM ${bpm} · synced`
    : `BPM ${bpm} · tap T to sync`;
}

function prepareReady() {
  state.phase = 'ready';
  state.notes = [];
  state.effects = [];
  state.waiting = false;
  state.winner = null;
  state.draw = false;
  state.endReason = '';
  state.mapped = false;
  state.chartPlayerCursor = 0;
  state.taps = [];
  state.tapBpm = null;
  state.tapPhase = null;

  players.forEach((player) => {
    player.score = 0;
    player.combo = 0;
    player.zone = 2;
    player.zoneMovedAt = -Infinity;
    player.chartZoneCursor = player.index % ZONE_PATTERN.length;
    player.chartLastTime = -Infinity;
    player.chartLastZone = 2;
  });

  layoutPlayers();
  setSource(readSource());
  renderRoster();
  showOverlay('ready');
  sendArcadeState(true);
}

function showOverlay(mode) {
  el.overlay.hidden = false;

  if (mode === 'paused') {
    el.sync.hidden = true;
    el.source.hidden = true;
    el.overlayKicker.textContent = 'Paused';
    el.overlayTitle.textContent = 'The beat can wait.';
    el.overlayCopy.textContent = state.mode === 'room'
      ? 'The room track keeps playing while the arcade is paused.'
      : 'The practice round is waiting.';
    el.start.textContent = 'Resume';
    el.start.disabled = false;
    el.overlaySmall.textContent = 'Space to resume · Esc to close';
    setTimeout(() => { if (state.open && !el.overlay.hidden) el.start.focus(); }, 30);
    return;
  }

  if (mode === 'over') {
    el.sync.hidden = true;
    el.source.hidden = true;
    const finalScores = players.filter((player) => player.joined)
      .map((player) => `${player.name} ${player.score}`)
      .join(' · ');
    const winner = state.winner;
    el.overlayKicker.textContent = 'Round complete';
    el.overlayTitle.textContent = winner
      ? `${winner.name} wins.`
      : state.draw ? 'Dead heat.' : 'Round complete.';
    el.overlayCopy.textContent = state.endReason === 'track'
      ? `The track ended or changed. Final scores — ${finalScores}.`
      : `60-second round. Final scores — ${finalScores}.`;
    el.start.textContent = 'Play again';
    el.start.disabled = false;
    el.overlaySmall.textContent = 'Next round starts automatically · Esc to close';
    setTimeout(() => { if (state.open && !el.overlay.hidden) el.start.focus(); }, 30);
    return;
  }

  el.overlayKicker.textContent = '0–4 local · unlimited phones';
  el.overlayTitle.textContent = 'Match the zone.';
  el.overlayCopy.textContent = 'Notes ride the beat from the center. Steer your ship across five zones and be in the matching one before they land.';
  el.start.textContent = 'Start round';
  el.overlaySmall.textContent = 'A/D · ←/→ · F/G · J/L to steer · P pause';
  el.sync.hidden = !(state.mode === 'room' && state.sourcePlaying);
  el.source.hidden = false;
  el.start.disabled = !(state.mode === 'practice' || state.sourcePlaying);
  setSource(readSource());
}

function noteArcadeActivity() {
  if (state.open) state.lastActivityAt = performance.now();
}

function openArcade() {
  if (state.open) return;

  state.open = true;
  state.lastActivityAt = performance.now();
  state.previousFocus = document.activeElement;
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  state.last = 0;

  if (state.stars.length === 0) {
    state.stars = Array.from({ length: 84 }, () => ({
      x: Math.random() * COURT_W,
      y: Math.random() * COURT_H,
      r: Math.random() * 1.3 + 0.3,
      a: Math.random() * 0.24 + 0.035,
    }));
  }

  arcade.hidden = false;
  arcade.classList.toggle('arcade--room', Boolean(state.sourceRoomCode));
  document.body.classList.add('arcade-open');
  resetSession();
  prepareReady();
  connectArcadeSocket();
  draw(0);
  state.raf = requestAnimationFrame(frame);
  setTimeout(() => { if (state.open && !el.overlay.hidden) el.start.focus(); }, 50);
  announce(state.mode === 'room'
    ? 'Asteroid Beat open. Reading the room track.'
    : 'Asteroid Beat open. Practice chart at 120 BPM.');
}

function closeArcade() {
  if (!state.open) return;

  state.open = false;
  closeArcadeSocket();
  cancelAnimationFrame(state.raf);
  state.raf = 0;
  state.beatmapAbort?.abort();
  state.beatmapAbort = null;
  arcade.hidden = true;
  document.body.classList.remove('arcade-open');

  if (state.previousFocus instanceof HTMLElement && document.contains(state.previousFocus)) {
    state.previousFocus.focus();
  }
  state.previousFocus = null;
}

function nearestGridValue(times, time) {
  if (!Array.isArray(times) || times.length === 0) return null;
  let low = 0;
  let high = times.length - 1;
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if (times[mid] <= time) low = mid;
    else high = mid;
  }
  return Math.abs(times[low] - time) <= Math.abs(times[high] - time) ? times[low] : times[high];
}

function recordMappedTap(source) {
  const chart = state.beatmap;
  if (!chart) return;
  const time = source.time;
  const last = state.taps[state.taps.length - 1];
  if (last !== undefined && time - last < 0.2) return;

  state.taps.push(time);
  if (state.taps.length > 8) state.taps.shift();

  if (state.taps.length < 3) {
    el.bpm.textContent = 'Tap a few more…';
    return;
  }

  const grid = Array.isArray(chart.beats) && chart.beats.length
    ? chart.beats
    : chart.onsets.map((onset) => onset[0]);
  const diffs = [];
  for (const tap of state.taps) {
    const nearest = nearestGridValue(grid, tap);
    if (nearest === null || Math.abs(tap - nearest) > 0.35) continue;
    diffs.push(tap - nearest);
  }
  if (diffs.length < 2) {
    el.bpm.textContent = 'Tap a few more…';
    return;
  }

  diffs.sort((a, b) => a - b);
  const median = diffs[Math.floor(diffs.length / 2)];
  state.chartOffset = clamp(median, -0.35, 0.35);
  updateBpmText();
  announce(`Beat sync ${state.chartOffset >= 0 ? '+' : ''}${Math.round(state.chartOffset * 1000)} ms.`);
  addEffect({ type: 'sync', x: COURT_W / 2, y: COURT_H / 2, life: 0.4 });
}

function recordTap() {
  if (state.phase !== 'ready' || state.mode !== 'room') return;
  if (state.beatmapState === 'loading') return;

  const source = readSource();
  if (!source.playing) return;

  if (state.beatmapState === 'ready' && state.beatmap) {
    recordMappedTap(source);
    return;
  }

  const time = source.time;
  const last = state.taps[state.taps.length - 1];
  if (last !== undefined && time - last < 0.2) return;

  state.taps.push(time);
  if (state.taps.length > 7) state.taps.shift();

  const intervals = [];
  for (let index = 1; index < state.taps.length; index += 1) {
    const delta = state.taps[index] - state.taps[index - 1];
    if (delta >= 0.28 && delta <= 1.5) intervals.push(delta);
  }

  if (intervals.length >= 2) {
    intervals.sort((a, b) => a - b);
    const median = intervals[Math.floor(intervals.length / 2)];
    state.tapBpm = clamp(60 / median, 60, 200);
    state.tapPhase = time;
    state.bpm = state.tapBpm;
    updateBpmText();
    announce(`Beat synced at ${Math.round(state.tapBpm)} BPM.`);
    addEffect({ type: 'sync', x: COURT_W / 2, y: COURT_H / 2, life: 0.4 });
  } else {
    el.bpm.textContent = 'Tap a few more…';
  }
}

function startOrResume() {
  if (state.phase === 'paused') {
    state.phase = 'playing';
    state.last = 0;

    if (state.mode === 'room') {
      const source = readSource();
      if (source.mode === 'room') {
        state.musicTime = source.time;
        state.sourcePlaying = source.playing;
        state.sourceDuration = source.duration;
        state.notes = [];
        state.effects = [];
        if (state.mapped) {
          state.notes = buildMappedNotes(
            state.beatmap,
            state.roundStart,
            state.roundEnd,
            state.musicTime + MAPPED_LEAD,
          );
        } else {
          state.nextBeat = Math.max(
            0,
            Math.ceil((state.musicTime + LEAD_IN - state.beatPhase) / state.spb) - 1,
          );
        }
      }
    }

    hideOverlay();
    el.shell.focus();
    announce('Round resumed.');
    sendArcadeState(true);
    return;
  }

  if (state.phase === 'over') {
    state.autoNextAt = 0;
    state.autoStartPending = false;
    prepareReady();
    return;
  }

  if (state.phase !== 'ready') return;
  if (state.beatmapState === 'loading') {
    announce('Still reading the track. One moment.');
    return;
  }
  if (!players.some((player) => player.joined)) {
    announce('Press a key or join from a phone to add a pilot.');
    return;
  }
  startRound();
}

function startFromInput() {
  if (state.phase !== 'ready') return;
  if (!players.some((player) => player.joined)) return;
  if (state.beatmapState === 'loading') {
    state.autoStartPending = true;
    return;
  }
  startRound();
}

function startRound() {
  const source = readSource();
  if (source.mode === 'room' && !source.playing) {
    setSource(source);
    showOverlay('ready');
    announce('The room track is paused. Start it in the room and reopen the arcade.');
    return;
  }

  state.phase = 'playing';
  state.mode = source.mode;
  state.sourceKey = source.key;
  state.sourceTitle = source.title;
  state.sourcePlaying = source.playing;
  state.sourceDuration = source.duration;
  state.sourceSeed = hashString(source.key);
  state.musicTime = source.mode === 'room' ? source.time : 0;
  state.practiceTime = 0;
  state.waiting = false;
  state.winner = null;
  state.draw = false;
  state.endReason = '';
  state.notes = [];
  state.effects = [];
  state.chartPlayerCursor = 0;
  state.autoStartPending = false;
  state.autoNextAt = 0;
  layoutPlayers();

  const startTime = source.mode === 'room' ? source.time : 0;
  state.roundStart = startTime;
  state.roundEnd = startTime + ROUND_SECONDS;
  if (source.duration > 0) {
    state.roundEnd = Math.min(state.roundEnd, source.duration - 0.35);
  }
  if (state.roundEnd <= startTime + 1.5) {
    state.roundEnd = startTime + ROUND_SECONDS;
  }

  const chart = source.mode === 'room'
    && state.beatmap
    && state.beatmap.key === source.key
    ? state.beatmap
    : null;
  let mappedNotes = chart
    ? buildMappedNotes(chart, startTime, state.roundEnd, startTime + MAPPED_LEAD)
    : [];
  if (mappedNotes.length && state.chartOffset) {
    mappedNotes = mappedNotes
      .map((note) => ({ ...note, time: note.time + state.chartOffset }))
      .filter((note) => note.time >= startTime + 0.5 && note.time <= state.roundEnd + 0.4);
  }
  state.mapped = mappedNotes.length > 0;

  let bpm;
  if (state.mapped) {
    bpm = Number(chart.bpm) > 0 ? chart.bpm : fallbackBpm(source.key);
    state.beatPhase = 0;
    state.nextBeat = 0;
    state.notes = mappedNotes;
  } else {
    bpm = state.tapBpm || fallbackBpm(source.key);
    state.beatPhase = state.tapPhase ?? 0;
    state.spb = 60 / bpm;
    state.nextBeat = Math.ceil((startTime + LEAD_IN - state.beatPhase) / state.spb) - 1;
    if (state.nextBeat < 0) state.nextBeat = 0;
    state.notes = [];
  }

  state.bpm = bpm;
  state.spb = 60 / bpm;

  players.forEach((player) => {
    player.score = 0;
    player.combo = 0;
    player.zone = 2;
    player.zoneMovedAt = -Infinity;
    player.chartZoneCursor = player.index % ZONE_PATTERN.length;
    player.chartLastTime = -Infinity;
    player.chartLastZone = 2;
  });

  renderRoster();
  hideOverlay();
  el.shell.focus();
  announce(source.mode === 'room'
    ? `Round started on ${source.title}${state.mapped ? ' with the mapped beat' : ''}. Steer into the lit zone.`
    : 'Practice round started. Steer into the lit zone.');
  sendArcadeState(true);
}

function finishRound(reason) {
  if (state.phase === 'over') return;

  state.phase = 'over';
  state.endReason = reason;
  state.waiting = false;

  const joined = players.filter((player) => player.joined);
  const best = joined.reduce((top, player) => (!top || player.score > top.score ? player : top), null);
  const leaders = best && best.score > 0
    ? joined.filter((player) => player.score === best.score)
    : [];
  state.winner = leaders.length === 1 ? leaders[0] : null;
  state.draw = leaders.length > 1;

  renderRoster();
  showOverlay('over');
  state.autoNextAt = performance.now() + 3500;
  announce(state.winner
    ? `${state.winner.name} wins with ${state.winner.score} points.`
    : state.draw ? 'The round ended in a draw.' : 'Round complete.');
  sendArcadeState(true);
}

function joinPilot(index) {
  const player = players[index];
  if (!player || player.joined || state.phase === 'over') return false;

  player.joined = true;
  player.score = 0;
  player.combo = 0;
  player.zone = 2;
  player.zoneMovedAt = -Infinity;
  player.chartZoneCursor = player.index % ZONE_PATTERN.length;
  player.chartLastTime = -Infinity;
  player.chartLastZone = 2;
  layoutPlayers();
  rebuildMappedFuture();

  renderRoster();
  if (state.phase === 'ready') refreshReadyUI();
  announce(`${player.name} joined.`);
  sendArcadeState(true);
  return true;
}

function addEffect(effect) {
  const max = effect.life ?? 0.7;
  state.effects.push({ ...effect, max, life: max });
}

function currentTime() {
  return state.mode === 'room' ? state.musicTime : state.practiceTime;
}

function movePilot(index, delta) {
  const player = players[index];
  if (!player?.joined) return false;

  const next = clamp(player.zone + delta, 0, ZONE_COUNT - 1);
  if (next === player.zone) return false;

  player.zone = next;
  player.zoneMovedAt = currentTime();
  renderRoster();
  sendArcadeState();
  return true;
}

function missNote(note) {
  if (note.judged || note.missed) return;

  const player = players[note.pilot];
  if (!player?.joined) {
    note.ignored = true;
    return;
  }

  note.missed = true;
  note.fade = 0.28;
  player.lastJudge = { text: 'MISS', at: note.time };
  if (player.combo > 0) {
    player.combo = 0;
    renderRoster();
  }

  addEffect({
    type: 'judge',
    pilot: note.pilot,
    zone: note.zone,
    text: 'MISS',
    rgb: '140, 138, 148',
    life: 0.55,
  });
  sendArcadeState();
}

function breakHold(note, player) {
  note.holdBroken = true;
  note.holdActive = false;
  note.fade = 0.24;
  player.combo = 0;
  player.lastJudge = { text: 'BROKEN', at: currentTime() };
  addEffect({
    type: 'judge',
    pilot: note.pilot,
    zone: Array.isArray(note.slideZones) ? note.slideZones[note.slideZones.length - 1] : note.zone,
    text: 'BROKEN',
    rgb: '140, 138, 148',
    life: 0.6,
  });
  renderRoster();
  sendArcadeState();
}

function startHold(note) {
  if (!(note.duration > 0.2)) return;
  note.holdActive = true;
  note.holdEnd = note.time + note.duration;
  note.holdBroken = false;
  note.slideIndex = 0;
  note.fade = 1;
}

function judgeNote(note) {
  if (note.judged || note.missed || note.ignored) return;

  const player = players[note.pilot];
  if (!player?.joined) {
    note.ignored = true;
    return;
  }

  if (player.zone !== note.zone) {
    missNote(note);
    return;
  }

  note.judged = true;
  note.fade = 0.24;
  startHold(note);

  const settled = note.time - player.zoneMovedAt >= ZONE_SETTLE;
  player.lastJudge = { text: settled ? 'PERFECT' : 'GOOD', at: note.time };
  player.combo += 1;
  const base = settled ? 300 : 150;
  player.score += Math.round(base * (1 + Math.min(player.combo, 30) * 0.01));

  addEffect({
    type: 'judge',
    pilot: note.pilot,
    zone: note.zone,
    text: settled ? 'PERFECT' : 'GOOD',
    rgb: settled ? player.rgb : '255, 255, 255',
    life: 0.7,
  });
  renderRoster();
}

function scheduleNotes(current) {
  const activePlayers = players.filter((player) => player.joined).map((player) => player.index);
  const total = activePlayers.length;
  if (total === 0) return;

  while (true) {
    const time = state.beatPhase + state.nextBeat * state.spb;
    if (time > state.roundEnd + 0.1) break;
    if (time > current + NOTE_APPROACH + 0.6) break;

    const rng = mulberry32((state.sourceSeed ^ Math.imul(state.nextBeat, 2654435761)) >>> 0);
    const roll = rng();
    const heat = Math.floor(state.nextBeat / 16) % 2 === 1;
    const count = roll < 0.08
      ? 0
      : Math.min(total, Math.max(1, Math.ceil(total / 2) + (roll > 0.82 ? 1 : 0)));
    const start = state.chartPlayerCursor % total;

    for (let index = 0; index < count; index += 1) {
      const player = players[activePlayers[(start + index) % total]];
      const pattern = player.inputMode === 'tap'
        ? (heat ? TAP_HARD_ZONES : TAP_MEDIUM_ZONES)
        : (heat ? HARD_ZONES : ZONE_PATTERN);
      const zoneIndex = player.chartZoneCursor % pattern.length;
      player.chartZoneCursor = (zoneIndex + 1) % pattern.length;
      const zone = player.inputMode === 'tap'
        ? pattern[zoneIndex]
        : humanZone(
            pattern[zoneIndex],
            player.chartLastZone ?? 2,
            player.chartLastTime ?? -Infinity,
            time,
          );
      player.chartLastTime = time;
      player.chartLastZone = zone;
      state.notes.push({
        pilot: player.index,
        zone,
        time,
        judged: false,
        missed: false,
        fade: 0,
      });
    }

    state.chartPlayerCursor = (start + count) % total;
    state.nextBeat += 1;
  }
}

function judgeTapNote(note, player, delta) {
  if (note.judged || note.missed || note.ignored) return;
  note.judged = true;
  note.fade = 0.24;
  startHold(note);

  const perfect = delta <= 0.08;
  player.lastJudge = { text: perfect ? 'PERFECT' : 'GOOD', at: note.time };
  player.combo += 1;
  const base = perfect ? 300 : 150;
  player.score += Math.round(base * (1 + Math.min(player.combo, 30) * 0.01));

  addEffect({
    type: 'judge',
    pilot: player.index,
    zone: note.zone,
    text: perfect ? 'PERFECT' : 'GOOD',
    rgb: perfect ? player.rgb : '255, 255, 255',
    life: 0.7,
  });
  renderRoster();
  sendArcadeState();
}

function handleRemoteTap(player, zone) {
  player.zone = zone;
  player.pointerDown = true;
  player.zoneMovedAt = currentTime();
  renderRoster();

  const current = currentTime();
  let best = null;
  let bestDelta = Infinity;
  for (const note of state.notes) {
    if (note.pilot !== player.index || note.judged || note.missed || note.ignored) continue;
    if (note.zone !== zone) continue;
    const delta = Math.abs(note.time - current);
    if (delta <= PHONE_TAP_WINDOW && delta < bestDelta) {
      best = note;
      bestDelta = delta;
    }
  }

  if (best) judgeTapNote(best, player, bestDelta);
  else sendArcadeState();
}

function update(dt) {
  if (state.phase !== 'playing') return;

  if (state.mode === 'room') {
    const source = readSource();
    if (source.mode !== 'room' || source.key !== state.sourceKey) {
      finishRound('track');
      return;
    }

    const previousTime = state.musicTime;
    state.sourcePlaying = source.playing;
    state.sourceDuration = source.duration;
    state.musicTime = source.time;

    if (Math.abs(state.musicTime - previousTime) > 1.5) {
      state.effects = [];
      if (state.mapped) {
        // A seek or a transient widget-time jump should not blank the phone.
        // Keep future/active notes, rebuild the missing window, and merge.
        const keepUntil = state.musicTime - 0.35;
        const kept = state.notes.filter((note) => note.holdActive
          || note.judged
          || note.missed
          || note.time >= keepUntil);
        const rebuilt = buildMappedNotes(
          state.beatmap,
          state.roundStart,
          state.roundEnd,
          state.musicTime + MAPPED_LEAD,
        );
        state.notes = mergeNoteLists(kept, rebuilt);
      } else {
        state.notes = [];
        state.nextBeat = Math.max(
          0,
          Math.ceil((state.musicTime + LEAD_IN - state.beatPhase) / state.spb) - 1,
        );
      }
    }

    if (!source.playing) {
      state.waiting = true;
      return;
    }
    state.waiting = false;
  } else {
    state.practiceTime += dt;
  }

  const current = state.mode === 'room' ? state.musicTime : state.practiceTime;
  if (current >= state.roundEnd
    || (state.sourceDuration > 0 && current >= state.sourceDuration - 0.35)) {
    finishRound(state.mode === 'room' ? 'track' : 'round');
    return;
  }

  if (!state.mapped) scheduleNotes(current);

  for (const note of state.notes) {
    if (!note.judged && !note.missed && !note.ignored) {
      const player = players[note.pilot];
      if (player?.inputMode === 'tap') {
        if (current >= note.time + PHONE_MISS_GRACE) missNote(note);
      } else if (current >= note.time + ZONE_GRACE) {
        judgeNote(note);
      }
    }

    if (note.holdActive) {
      const player = players[note.pilot];
      const slidePath = Array.isArray(note.slideZones) ? note.slideZones : null;
      const slideMode = Boolean(slidePath && slidePath.length > 1);
      let inAllowedZone = player?.zone === note.zone;
      if (slideMode) {
        // Follow the zigzag in order: reaching the next waypoint advances the
        // slide. Early/late movement is fine; skipping a turn is not.
        let index = note.slideIndex || 0;
        while (index < slidePath.length - 1 && player?.zone === slidePath[index + 1]) {
          index += 1;
        }
        // A fast thumb can skip one waypoint between pointer samples; accept
        // that single skip but not a jump to the end.
        if (index + 2 < slidePath.length && player?.zone === slidePath[index + 2]) {
          index += 2;
        }
        note.slideIndex = index;
        inAllowedZone = true;
        // A phone slide is a hold-and-drag gesture. Lifting the thumb early
        // breaks it.
        if (player?.inputMode === 'tap' && !player?.pointerDown) inAllowedZone = false;
      }
      if (!player?.joined) {
        note.holdActive = false;
        note.ignored = true;
      } else if (!note.holdBroken && !inAllowedZone) {
        breakHold(note, player);
      } else if (current >= note.holdEnd) {
        const goal = slideMode ? slidePath[slidePath.length - 1] : note.zone;
        const reached = slideMode
          ? (note.slideIndex || 0) >= slidePath.length - 1
          : player.zone === goal;
        const graceEnd = note.holdEnd + (slideMode ? SLIDE_GRACE : 0);
        if (!reached && current < graceEnd) {
          // Give a thumb a beat to finish the last turn of a zigzag.
        } else if (!reached) {
          breakHold(note, player);
        } else {
          note.holdActive = false;
          note.fade = 0.3;
          if (!note.holdBroken) {
            const bonus = Math.round(120 + note.duration * 90);
            player.score += bonus;
            player.lastJudge = { text: `HOLD +${bonus}`, at: note.holdEnd };
            addEffect({
              type: 'judge',
              pilot: note.pilot,
              zone: goal,
              text: slideMode ? 'SLIDE' : 'HOLD',
              rgb: player.rgb,
              life: 0.8,
            });
            renderRoster();
          }
          sendArcadeState();
        }
      }
    }

    if (note.holdActive) note.fade = 1;
    else if (note.fade > 0) note.fade = Math.max(0, note.fade - dt);
  }

  for (const effect of state.effects) effect.life -= dt;
  state.effects = state.effects.filter((effect) => effect.life > 0);
  state.notes = state.notes.filter((note) => !note.ignored
    && !(note.judged && note.fade === 0)
    && !(note.missed && note.fade === 0));
}

function starfield() {
  for (const star of state.stars) {
    ctx.beginPath();
    ctx.arc(star.x, star.y, star.r, 0, TAU);
    ctx.fillStyle = `rgba(255, 255, 255, ${star.a})`;
    ctx.fill();
  }
}

function drawCore(current) {
  let pulse;
  if (state.phase === 'playing' || state.phase === 'paused') {
    const beat = ((current - state.beatPhase) / state.spb + 1) % 1;
    pulse = 1 + Math.max(0, 1 - beat * 4) * 0.2;
  } else {
    pulse = 1 + Math.sin(performance.now() / 460) * 0.08;
  }
  const glow = ctx.createRadialGradient(CENTER.x, CENTER.y, 0, CENTER.x, CENTER.y, 96 * pulse);
  glow.addColorStop(0, 'rgba(255, 255, 255, 0.16)');
  glow.addColorStop(0.4, 'rgba(143, 227, 255, 0.07)');
  glow.addColorStop(1, 'transparent');
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(CENTER.x, CENTER.y, 96 * pulse, 0, TAU);
  ctx.fill();

  ctx.save();
  ctx.shadowColor = 'rgba(255, 255, 255, 0.95)';
  ctx.shadowBlur = 22;
  ctx.beginPath();
  ctx.arc(CENTER.x, CENTER.y, 9 * pulse, 0, TAU);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
  ctx.fill();
  ctx.restore();
}

function drawZoneTick(player, angle) {
  const x = CENTER.x + Math.cos(angle) * RING_RADIUS;
  const y = CENTER.y + Math.sin(angle) * RING_RADIUS;

  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle + Math.PI / 2);
  ctx.strokeStyle = `rgba(${player.rgb}, 0.24)`;
  ctx.lineWidth = 1.5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-4.5, 0);
  ctx.lineTo(4.5, 0);
  ctx.stroke();
  ctx.restore();
}

function drawKeyHint(player, zone, label) {
  const angle = player.zoneAngles[zone];
  const x = CENTER.x + Math.cos(angle) * (RING_RADIUS + 17);
  const y = CENTER.y + Math.sin(angle) * (RING_RADIUS + 17);
  ctx.fillStyle = `rgba(${player.rgb}, 0.72)`;
  ctx.font = '600 9px Inter, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, x, y);
}

function drawZoneMarkers() {
  for (const player of players) {
    if (!player.joined) continue;

    const activeAngle = player.zoneAngles[player.zone];
    const zoneHalf = (player.zoneStep || TAU / ZONE_COUNT) / 2;
    ctx.save();
    ctx.fillStyle = `rgba(${player.rgb}, 0.09)`;
    ctx.beginPath();
    ctx.moveTo(CENTER.x, CENTER.y);
    ctx.arc(CENTER.x, CENTER.y, RING_RADIUS, activeAngle - zoneHalf, activeAngle + zoneHalf);
    ctx.closePath();
    ctx.fill();

    ctx.lineCap = 'round';
    ctx.strokeStyle = `rgba(${player.rgb}, 0.2)`;
    ctx.lineWidth = Math.min(24, Math.max(10, zoneHalf * RING_RADIUS * 0.7));
    ctx.beginPath();
    ctx.arc(CENTER.x, CENTER.y, RING_RADIUS, activeAngle - zoneHalf * 0.82, activeAngle + zoneHalf * 0.82);
    ctx.stroke();
    ctx.strokeStyle = `rgba(${player.rgb}, 0.68)`;
    ctx.lineWidth = Math.min(9, Math.max(3.5, zoneHalf * RING_RADIUS * 0.32));
    ctx.shadowColor = `rgba(${player.rgb}, 0.8)`;
    ctx.shadowBlur = 18;
    ctx.beginPath();
    ctx.arc(CENTER.x, CENTER.y, RING_RADIUS, activeAngle - zoneHalf * 0.82, activeAngle + zoneHalf * 0.82);
    ctx.stroke();
    ctx.restore();

    for (let zone = 0; zone < ZONE_COUNT; zone += 1) {
      if (zone === player.zone) continue;
      drawZoneTick(player, player.zoneAngles[zone]);
    }

    const dotX = CENTER.x + Math.cos(activeAngle) * RING_RADIUS;
    const dotY = CENTER.y + Math.sin(activeAngle) * RING_RADIUS;
    ctx.save();
    ctx.fillStyle = `rgba(${player.rgb}, 0.95)`;
    ctx.shadowColor = `rgba(${player.rgb}, 0.9)`;
    ctx.shadowBlur = 14;
    ctx.beginPath();
    ctx.arc(dotX, dotY, 3.5, 0, TAU);
    ctx.fill();
    ctx.restore();

    if (!player.remote && player.keys.length > 1) {
      drawKeyHint(player, 0, player.keys[0]);
      drawKeyHint(player, ZONE_COUNT - 1, player.keys[1]);
    }
  }
}

function drawNotes(current) {
  for (const note of state.notes) {
    const player = players[note.pilot];
    if (!player?.joined) continue;
    const angle = player.zoneAngles[note.zone];
    if (angle === undefined) continue;

    const progress = 1 - (note.time - current) / NOTE_APPROACH;
    if (progress < 0) continue;

    let alpha = 1;
    if (note.holdActive) alpha = 1;
    else if (note.judged) alpha = Math.max(0, note.fade / 0.24);
    else if (note.missed) alpha = Math.max(0, note.fade / 0.28);
    if (alpha <= 0) continue;

    const radius = CORE_RADIUS + (RING_RADIUS - CORE_RADIUS) * clamp(progress, 0, 1.16);
    const x = CENTER.x + Math.cos(angle) * radius;
    const y = CENTER.y + Math.sin(angle) * radius;
    const size = 9 + 3 * Math.sin(Math.min(progress, 1) * Math.PI);

    const slidePath = Array.isArray(note.slideZones) ? note.slideZones : null;
    let endX = x;
    let endY = y;
    if (slidePath && slidePath.length > 1) {
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = `rgba(${player.rgb}, ${note.holdActive ? 0.9 : 0.45})`;
      ctx.lineWidth = note.holdActive ? 7 : 5;
      ctx.shadowColor = `rgba(${player.rgb}, 0.7)`;
      ctx.shadowBlur = note.holdActive ? 18 : 8;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < slidePath.length; i += 1) {
        const angleAt = player.zoneAngles[slidePath[i]];
        if (angleAt === undefined) continue;
        const at = note.time + (note.duration * i) / (slidePath.length - 1);
        const progressAt = 1 - (at - current) / NOTE_APPROACH;
        if (progressAt < 0) continue;
        const radiusAt = CORE_RADIUS + (RING_RADIUS - CORE_RADIUS) * clamp(progressAt, 0, 1.16);
        const px = CENTER.x + Math.cos(angleAt) * radiusAt;
        const py = CENTER.y + Math.sin(angleAt) * radiusAt;
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
        endX = px;
        endY = py;
      }
      if (started) ctx.stroke();
      ctx.beginPath();
      ctx.arc(endX, endY, note.holdActive ? 6 : 4.5, 0, TAU);
      ctx.fillStyle = `rgba(${player.rgb}, 0.7)`;
      ctx.fill();
      ctx.strokeStyle = `rgba(${player.rgb}, 0.95)`;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.restore();
    }

    if (!slidePath && note.duration > 0.2) {
      const tailProgress = 1 - (note.time + note.duration - current) / NOTE_APPROACH;
      if (tailProgress >= 0) {
        const tailRadius = CORE_RADIUS + (RING_RADIUS - CORE_RADIUS) * clamp(tailProgress, 0, 1.16);
        const tailX = CENTER.x + Math.cos(angle) * tailRadius;
        const tailY = CENTER.y + Math.sin(angle) * tailRadius;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.lineCap = 'round';
        ctx.strokeStyle = `rgba(${player.rgb}, ${note.holdActive ? 0.9 : 0.5})`;
        ctx.lineWidth = note.holdActive ? 9 : 6;
        ctx.shadowColor = `rgba(${player.rgb}, 0.7)`;
        ctx.shadowBlur = note.holdActive ? 18 : 9;
        ctx.beginPath();
        ctx.moveTo(tailX, tailY);
        ctx.lineTo(x, y);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(tailX, tailY, note.holdActive ? 4.5 : 3.5, 0, TAU);
        ctx.fillStyle = `rgba(${player.rgb}, 0.85)`;
        ctx.fill();
        ctx.restore();
      }
    }

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = `rgba(${player.rgb}, 0.2)`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x - Math.cos(angle) * 22, y - Math.sin(angle) * 22);
    ctx.lineTo(x, y);
    ctx.stroke();
    ctx.translate(x, y);

    ctx.beginPath();
    ctx.arc(0, 0, size, 0, TAU);
    ctx.fillStyle = 'rgba(13, 14, 20, 0.96)';
    ctx.fill();
    ctx.strokeStyle = `rgba(${player.rgb}, 0.95)`;
    ctx.lineWidth = 2;
    ctx.shadowColor = `rgba(${player.rgb}, 0.8)`;
    ctx.shadowBlur = 14;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(0, 0, Math.max(2.2, size * 0.32), 0, TAU);
    ctx.fillStyle = `rgba(${player.rgb}, 0.9)`;
    ctx.fill();
    ctx.restore();
  }
}

function drawZoneLines() {
  for (const player of players) {
    if (!player.joined) continue;
    for (const angle of player.zoneAngles) {
      ctx.strokeStyle = `rgba(${player.rgb}, 0.04)`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(CENTER.x, CENTER.y);
      ctx.lineTo(
        CENTER.x + Math.cos(angle) * RING_RADIUS,
        CENTER.y + Math.sin(angle) * RING_RADIUS,
      );
      ctx.stroke();
    }
  }
}

function drawPlayerLabels() {
  for (const player of players) {
    if (!player.joined) continue;

    const x = CENTER.x + Math.cos(player.base) * (RING_RADIUS + 48);
    const y = CENTER.y + Math.sin(player.base) * (RING_RADIUS + 48);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = `rgba(${player.rgb}, 0.9)`;
    ctx.font = '600 10.5px Inter, system-ui, sans-serif';
    ctx.fillText(`${player.name} ${player.score}`, x, y);

    for (let zone = 0; zone < ZONE_COUNT; zone += 1) {
      ctx.beginPath();
      ctx.arc(x + (zone - (ZONE_COUNT - 1) / 2) * 8, y + 13, zone === player.zone ? 2.2 : 1.5, 0, TAU);
      ctx.fillStyle = zone === player.zone
        ? `rgba(${player.rgb}, 0.95)`
        : 'rgba(255, 255, 255, 0.14)';
      ctx.fill();
    }

    if (player.combo > 1) {
      ctx.fillStyle = `rgba(${player.rgb}, 0.55)`;
      ctx.font = '9px Inter, system-ui, sans-serif';
      ctx.fillText(`x${player.combo}`, x, y + 26);
    }
  }
}

function drawEffects() {
  for (const effect of state.effects) {
    const progress = 1 - effect.life / effect.max;

    if (effect.type === 'sync') {
      ctx.strokeStyle = `rgba(255, 255, 255, ${(1 - progress) * 0.18})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(CENTER.x, CENTER.y, 28 + progress * 55, 0, TAU);
      ctx.stroke();
      continue;
    }

    if (effect.type === 'judge') {
      const player = players[effect.pilot];
      if (!player?.joined) continue;
      const angle = player.zoneAngles[effect.zone];
      if (angle === undefined) continue;
      const x = CENTER.x + Math.cos(angle) * (RING_RADIUS + 2);
      const y = CENTER.y + Math.sin(angle) * (RING_RADIUS + 2);
      ctx.globalAlpha = Math.min(1, effect.life / effect.max * 1.6);
      ctx.strokeStyle = `rgba(${effect.rgb}, ${(1 - progress) * 0.55})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, y, 11 + progress * 24, 0, TAU);
      ctx.stroke();
      const textRadius = RING_RADIUS - 36 - progress * 12;
      const textX = CENTER.x + Math.cos(angle) * textRadius;
      const textY = CENTER.y + Math.sin(angle) * textRadius;
      ctx.fillStyle = `rgba(${effect.rgb}, 0.95)`;
      ctx.font = '600 11px Inter, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(effect.text, textX, textY);
      ctx.globalAlpha = 1;
    }
  }
}

function drawHud() {
  const sourceTitle = state.mode === 'practice' ? 'Practice' : state.sourceTitle;
  const bpm = Math.round(state.bpm);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.34)';
  ctx.font = '600 10px Inter, system-ui, sans-serif';
  const shortTitle = sourceTitle.length > 44 ? `${sourceTitle.slice(0, 43)}…` : sourceTitle;
  const mode = state.mapped ? `mapped · ${bpm} BPM` : `${bpm} BPM`;
  ctx.fillText(`${shortTitle}  ·  ${mode}`, COURT_W / 2, 26);

  const current = state.mode === 'room' ? state.musicTime : state.practiceTime;
  if (state.phase !== 'ready') {
    const total = Math.max(0.1, state.roundEnd - state.roundStart);
    const progress = clamp((current - state.roundStart) / total, 0, 1);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(80, COURT_H - 16);
    ctx.lineTo(COURT_W - 80, COURT_H - 16);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.3)';
    ctx.beginPath();
    ctx.moveTo(80, COURT_H - 16);
    ctx.lineTo(80 + (COURT_W - 160) * progress, COURT_H - 16);
    ctx.stroke();
  }

  if (state.waiting) {
    ctx.fillStyle = 'rgba(7, 8, 12, 0.72)';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.lineWidth = 1;
    const w = 330;
    const h = 62;
    ctx.beginPath();
    ctx.roundRect(CENTER.x - w / 2, CENTER.y - h / 2, w, h, 12);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.8)';
    ctx.font = '600 12px Inter, system-ui, sans-serif';
    ctx.fillText('MUSIC PAUSED', CENTER.x, CENTER.y - 8);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.4)';
    ctx.font = '10px Inter, system-ui, sans-serif';
    ctx.fillText('Waiting for the room track to resume…', CENTER.x, CENTER.y + 12);
  }
}

function draw(now) {
  ctx.clearRect(0, 0, COURT_W, COURT_H);

  const background = ctx.createLinearGradient(0, 0, 0, COURT_H);
  background.addColorStop(0, '#0c0c13');
  background.addColorStop(0.55, '#090a10');
  background.addColorStop(1, '#08090d');
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, COURT_W, COURT_H);

  starfield();

  const centerGlow = ctx.createRadialGradient(CENTER.x, CENTER.y, 0, CENTER.x, CENTER.y, RING_RADIUS * 1.6);
  centerGlow.addColorStop(0, 'rgba(91, 207, 250, 0.06)');
  centerGlow.addColorStop(0.55, 'rgba(245, 169, 184, 0.03)');
  centerGlow.addColorStop(1, 'transparent');
  ctx.fillStyle = centerGlow;
  ctx.fillRect(0, 0, COURT_W, COURT_H);

  drawZoneLines();

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(CENTER.x, CENTER.y, RING_RADIUS, 0, TAU);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.03)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(CENTER.x, CENTER.y, RING_RADIUS - 30, 0, TAU);
  ctx.stroke();

  const current = state.mode === 'room' ? state.musicTime : state.practiceTime;
  drawCore(current);
  drawNotes(current);

  drawZoneMarkers();

  drawPlayerLabels();
  drawEffects();
  drawHud();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '600 10px Inter, system-ui, sans-serif';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.fillText('A S T E R O I D   B E A T', COURT_W / 2, COURT_H - 42);
}

function frame(now) {
  if (!state.open) return;

  const dt = state.last ? Math.min(0.05, (now - state.last) / 1000) : 0;
  state.last = now;

  if (state.phase === 'playing') update(dt);
  sendArcadeState();

  if (state.phase === 'over' && state.autoNextAt && now >= state.autoNextAt) {
    state.autoNextAt = 0;
    state.autoStartPending = true;
    prepareReady();
  }

  if (state.phase === 'ready' && state.autoStartPending
    && state.beatmapState !== 'loading'
    && players.some((player) => player.joined)
    && (state.mode === 'practice' || state.sourcePlaying)) {
    state.autoStartPending = false;
    startRound();
  }

  // A room host screen should not linger over the room forever. Close it
  // once nothing has happened for 30s and no remote controller is still
  // connected. Local pilots do not block this: leaving the keyboard idle is
  // exactly the "no activity" case.
  if (state.sourceRoomCode
    && state.lastActivityAt
    && now - state.lastActivityAt > ARCADE_IDLE_CLOSE_MS
    && !players.some((player) => player.remote && player.online)) {
    closeArcade();
    return;
  }

  if (state.phase === 'ready' && now - state.readyPollAt > 500) {
    state.readyPollAt = now;
    setSource(readSource());
  }
  draw(now);
  state.raf = requestAnimationFrame(frame);
}

function hideOverlay() {
  el.overlay.hidden = true;
  el.sync.hidden = true;
  el.source.hidden = true;
}

/* ------------------------------------------------------------------ */
/* Events                                                              */
/* ------------------------------------------------------------------ */

document.querySelectorAll('[data-arcade-open]').forEach((button) => {
  button.addEventListener('click', (event) => {
    event.preventDefault();
    openArcade();
  });
});

el.close.addEventListener('click', closeArcade);
el.start.addEventListener('click', startOrResume);
el.tap.addEventListener('click', recordTap);

el.arcade.addEventListener('pointerdown', noteArcadeActivity, { passive: true });

el.arcade.addEventListener('click', (event) => {
  if (event.target === el.arcade) closeArcade();
});

window.addEventListener('keydown', (event) => {
  if (!state.open) {
    if (event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;

    konamiBuffer.push(event.code);
    if (konamiBuffer.length > KONAMI.length) konamiBuffer.shift();

    const matchesPrefix = konamiBuffer.every((code, index) => code === KONAMI[index]);
    if (matchesPrefix && konamiBuffer.length >= 9 && isTextTarget(event.target)) {
      event.preventDefault();
    }

    if (matchesPrefix && konamiBuffer.length === KONAMI.length) {
      konamiBuffer = [];
      openArcade();
    }
    return;
  }

  noteArcadeActivity();

  const move = keyToMove.get(event.code);
  if (move) {
    event.preventDefault();
    if (event.repeat) return;

    const player = players[move.pilot];
    if (!player.joined) {
      joinPilot(move.pilot);
      if (state.phase === 'ready') startFromInput();
      return;
    }
    if (state.phase === 'ready') {
      startFromInput();
      return;
    }
    if (state.phase === 'playing' || state.phase === 'paused') {
      movePilot(move.pilot, move.delta);
    }
    return;
  }

  if (event.code === 'KeyT') {
    event.preventDefault();
    if (!event.repeat) recordTap();
    return;
  }

  if (event.code === 'Space') {
    event.preventDefault();
    if (state.phase === 'ready' || state.phase === 'paused' || state.phase === 'over') {
      startOrResume();
    }
    return;
  }

  if (event.code === 'KeyP') {
    event.preventDefault();
    if (state.phase === 'playing') {
      state.phase = 'paused';
      showOverlay('paused');
      announce('Round paused.');
      sendArcadeState(true);
    } else if (state.phase === 'paused') {
      startOrResume();
    }
    return;
  }

  if (event.code === 'Escape') {
    event.preventDefault();
    closeArcade();
  }
});

window.addEventListener('keyup', (event) => {
  if (!state.open) return;
  if (keyToMove.has(event.code)) event.preventDefault();
});

document.addEventListener('visibilitychange', () => {
  if (state.open && document.hidden && state.phase === 'playing') {
    state.phase = 'paused';
    showOverlay('paused');
    sendArcadeState(true);
  }
});






window.KateboxArcade = { open: openArcade };




















