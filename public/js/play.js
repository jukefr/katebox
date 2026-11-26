/* Asteroid Beat phone/keyboard controller. */

const ZONE_COUNT = 5;
const ZONE_NAMES = ['Far left', 'Left', 'Centre', 'Right', 'Far right'];

const params = new URLSearchParams(location.search);
const pathParts = location.pathname.split('/').filter(Boolean);
const code = String(pathParts[1] || params.get('code') || '').toUpperCase();
const autoJoin = params.get('auto') === '1';
const queryName = (params.get('name') || '').slice(0, 24);

const els = {
  join: document.querySelector('#play-join'),
  game: document.querySelector('#play-game'),
  code: document.querySelector('#play-code'),
  error: document.querySelector('#play-error'),
  name: document.querySelector('#play-name'),
  enter: document.querySelector('#play-enter'),
  playerName: document.querySelector('#play-player-name'),
  status: document.querySelector('#play-status'),
  score: document.querySelector('#play-score'),
  combo: document.querySelector('#play-combo'),
  targetName: document.querySelector('#play-target-name'),
  targetFill: document.querySelector('#play-target-fill'),
  strip: document.querySelector('#play-strip'),
  hitLine: document.querySelector('#play-hit-line'),
  notes: document.querySelector('#play-notes'),
  hint: document.querySelector('#play-hint'),
  joinHint: document.querySelector('#play-join-hint'),
  zones: [...document.querySelectorAll('.play-zone')],
  judge: document.querySelector('#play-judge'),
  note: document.querySelector('#play-note'),
  leave: document.querySelector('#play-leave'),
  startBtn: document.querySelector('#play-start'),
};

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function hslToRgb(hue, saturation, lightness) {
  const h = (((hue % 360) + 360) % 360) / 360;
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

function makeClientId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `p-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
}

function savedClientId() {
  try {
    const existing = sessionStorage.getItem('katebox.play.client');
    if (existing && /^[A-Za-z0-9_-]{8,64}$/.test(existing)) return existing;
    const created = makeClientId();
    sessionStorage.setItem('katebox.play.client', created);
    return created;
  } catch {
    return makeClientId();
  }
}

let clientId = savedClientId();
let socket = null;
let joined = false;
let joining = false;
let playerId = '';
let playerName = '';
let zone = 2;
let lastInputAt = 0;
let target = null;
let lastJudgeKey = '';
let lastPhase = '';
let inputSeq = 0;
let wrapZones = false;
let judgeTimer = 0;
let tapSeq = 0;
let modeApplied = false;
let autoRetry = 0;
let autoRetryTimer = 0;
const tapNotes = new Map();
const forcedMode = params.get('mode');
const coarsePointer = window.matchMedia?.('(pointer: coarse)')?.matches;
const finePointer = window.matchMedia?.('(pointer: fine)')?.matches;
let playMode = forcedMode === 'tap' || forcedMode === 'slide'
  ? forcedMode
  : (coarsePointer || (navigator.maxTouchPoints > 0 && !finePointer) ? 'tap' : 'slide');

function showError(message) {
  if (!els.error) return;
  els.error.textContent = message;
  els.error.hidden = !message;
}

function setStatus(message) {
  if (els.status) els.status.textContent = message;
}

function phaseStatus(phase) {
  if (phase === 'playing') return 'Playing';
  if (phase === 'paused') return 'Paused by host';
  if (phase === 'over') return 'Round complete';
  return 'Lobby';
}

function setZone(value) {
  zone = clamp(Math.round(value), 0, ZONE_COUNT - 1);
  els.strip.style.setProperty('--zone', zone);
}

function clearTapNotes() {
  for (const note of tapNotes.values()) note.el.remove();
  tapNotes.clear();
}

function applyMode(mode) {
  const nextMode = mode === 'tap' ? 'tap' : 'slide';
  if (modeApplied && nextMode === playMode) return;
  modeApplied = true;
  playMode = nextMode;
  const isTap = playMode === 'tap';
  els.game.classList.toggle('is-tap', isTap);
  document.body.classList.toggle('play-tap-mode', isTap && joined);
  els.hint.innerHTML = isTap
    ? 'Tap the orb when it reaches the line'
    : 'Swipe left or right · or use <kbd>←</kbd> / <kbd>→</kbd>';
  if (els.joinHint) {
    els.joinHint.innerHTML = isTap
      ? 'Tap the orbs as they reach the line.'
      : 'Swipe or press <kbd>←</kbd> <kbd>→</kbd> to slide between the five zones.';
  }
  if (isTap) {
    target = null;
    renderTarget();
  } else {
    clearTapNotes();
  }
}

function updateSlideVisual(entry, elapsed, originZone = entry.zone) {
  const path = entry.slideZones;
  if (!Array.isArray(path) || path.length < 2) {
    entry.el.classList.remove('is-slide');
    return;
  }
  const column = Math.max(1, els.notes.clientWidth) / ZONE_COUNT;
  const rows = Math.max(12, (entry.duration / 2.2) * Math.max(1, els.notes.clientHeight) * 0.9);
  const segments = path.length - 1;
  const progress = clamp(elapsed, 0, 1);
  const segment = Math.min(segments - 1, Math.max(0, Math.floor(progress * segments)));
  const local = progress * segments - segment;
  const points = [];
  const startX = ((path[segment] - originZone) + (path[segment + 1] - path[segment]) * local) * column;
  points.push(`${startX.toFixed(1)},0`);
  for (let i = segment + 1; i <= segments; i += 1) {
    const fraction = i / segments;
    if (fraction < progress - 0.001) continue;
    const x = (path[i] - originZone) * column;
    const y = -(fraction - progress) * rows;
    points.push(`${x.toFixed(1)},${y.toFixed(1)}`);
  }
  entry.polyline.setAttribute('points', points.join(' '));
  const last = path[segments];
  entry.targetCircle.setAttribute('cx', ((last - originZone) * column).toFixed(1));
  entry.targetCircle.setAttribute('cy', (-(1 - progress) * rows).toFixed(1));
}

let tapNotesEmptySince = 0;

function updateTapNotes(list, forceClear = false) {
  const incoming = new Map();
  for (const note of Array.isArray(list) ? list : []) {
    if (!Number.isFinite(Number(note.zone)) || !Number.isFinite(Number(note.in))) continue;
    incoming.set(String(note.key), {
      zone: clamp(Math.round(Number(note.zone)), 0, ZONE_COUNT - 1),
      slideZones: Array.isArray(note.slideZones)
        ? note.slideZones.map((value) => clamp(Math.round(Number(value)), 0, ZONE_COUNT - 1))
        : null,
      in: Math.max(0, Number(note.in)),
      duration: Math.max(0, Number(note.duration) || 0),
      active: Boolean(note.active),
      left: Math.max(0, Number(note.left) || 0),
      receivedAt: performance.now(),
    });
  }

  // A host state frame can briefly arrive with no notes while it is
  // resyncing after a widget time update. Do not blink the whole field out
  // for that; keep the previous notes for a short grace period.
  if (incoming.size === 0 && tapNotes.size > 0 && !forceClear) {
    if (!tapNotesEmptySince) tapNotesEmptySince = performance.now();
    if (performance.now() - tapNotesEmptySince < 450) return;
  } else {
    tapNotesEmptySince = 0;
  }

  for (const [key, note] of tapNotes) {
    if (incoming.has(key)) continue;
    note.el.remove();
    tapNotes.delete(key);
  }

  for (const [key, note] of incoming) {
    let entry = tapNotes.get(key);
    if (!entry) {
      const el = document.createElement('i');
      el.className = 'play-tap-note';
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.classList.add('play-slide-path');
      svg.setAttribute('width', '1');
      svg.setAttribute('height', '1');
      const polyline = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
      polyline.setAttribute('fill', 'none');
      const targetCircle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      targetCircle.setAttribute('r', '4');
      svg.append(polyline, targetCircle);
      el.appendChild(svg);
      els.notes.appendChild(el);
      entry = {
        el,
        svg,
        polyline,
        targetCircle,
        zone: note.zone,
        slideZones: note.slideZones,
        in: note.in,
        duration: note.duration,
        active: note.active,
        left: note.left,
        receivedAt: note.receivedAt,
      };
      tapNotes.set(key, entry);
    } else {
      entry.zone = note.zone;
      entry.slideZones = note.slideZones;
      entry.in = note.in;
      entry.duration = note.duration;
      entry.active = note.active;
      entry.left = note.left;
      entry.receivedAt = note.receivedAt;
    }
    entry.el.style.setProperty('--zone', entry.zone);
    entry.el.dataset.slideZones = Array.isArray(entry.slideZones) ? entry.slideZones.join(',') : '';
    entry.el.classList.toggle('is-hold', entry.duration > 0.2);
    entry.el.classList.toggle('is-active', entry.active);
    entry.el.classList.toggle('is-slide', Array.isArray(entry.slideZones) && entry.slideZones.length > 1);
    updateSlideVisual(entry, 0);
  }
}

function tapZone(selected) {
  if (!joined || !socket || playMode !== 'tap') return;
  tapSeq += 1;
  socket.emit('arcade:tap', { zone: selected, seq: tapSeq });
  if (navigator.vibrate) navigator.vibrate(8);
  const element = els.zones[selected];
  if (element) {
    element.classList.add('is-tapped');
    setTimeout(() => element.classList.remove('is-tapped'), 120);
  }
}

function renderZoneClasses() {
  const remaining = target ? Math.max(0, target.in - (performance.now() - target.receivedAt) / 1000) : null;
  els.zones.forEach((element, index) => {
    element.classList.toggle('is-target', Boolean(target) && target.zone === index);
    element.classList.toggle('is-now', Boolean(target) && target.zone === index && remaining !== null && remaining < 0.2);
  });
}

function renderTarget() {
  if (!target) {
    els.targetName.textContent = 'Waiting for notes…';
    els.targetFill.style.transform = 'scaleX(0)';
    renderZoneClasses();
    return;
  }

  const remaining = Math.max(0, target.in - (performance.now() - target.receivedAt) / 1000);
  els.targetName.textContent = ZONE_NAMES[target.zone] || 'Centre';
  els.targetFill.style.transform = `scaleX(${clamp(remaining / 2.4, 0, 1)})`;
  renderZoneClasses();
}

function flashJudge(judge) {
  if (!judge || !judge.text) return;
  const key = `${judge.text}:${judge.at}`;
  if (key === lastJudgeKey) return;
  lastJudgeKey = key;

  const text = String(judge.text).toUpperCase();
  els.judge.textContent = text;
  els.judge.className = `play-judge is-${text.toLowerCase()}`;

  if (navigator.vibrate) {
    navigator.vibrate(text === 'MISS' ? [22, 30, 22] : 10);
  }

  clearTimeout(judgeTimer);
  judgeTimer = setTimeout(() => {
    els.judge.textContent = '';
    els.judge.className = 'play-judge';
  }, 620);
}

function renderState(snapshot) {
  if (!snapshot || (!snapshot.player && !Array.isArray(snapshot.players))) return;

  const phaseChanged = snapshot.phase !== lastPhase;
  if (phaseChanged) {
    if (snapshot.phase !== 'playing') lastJudgeKey = '';
    if (snapshot.phase === 'playing' || snapshot.phase === 'ready') {
      inputSeq = 0;
      lastInputAt = 0;
    }
    lastPhase = snapshot.phase;
  wrapZones = Boolean(snapshot.wrap);
  }

  const me = snapshot.player || (Array.isArray(snapshot.players) ? snapshot.players.find((player) => player.id === playerId) : null);
  if (!me) {
    setStatus('Waiting for host…');
    els.note.textContent = 'Waiting for the host to add you…';
    target = null;
    if (els.startBtn) els.startBtn.hidden = true;
    renderTarget();
    return;
  }

  playerName = me.name || playerName;
  els.playerName.textContent = playerName;
  els.score.textContent = String(me.score || 0);
  els.combo.textContent = me.combo > 1 ? `x${me.combo}` : '';

  const online = me.online !== false;
  const loading = snapshot.beatmapState === 'loading';
  const idle = Boolean(snapshot.sourceIdle);
  const trackPaused = !idle && snapshot.phase === 'ready' && snapshot.sourcePlaying === false;
  els.game.classList.toggle('is-loading', loading && online);
  setStatus(online
    ? (idle
      ? 'Waiting for a track'
      : loading
        ? 'Building map…'
        : trackPaused
          ? 'Track paused'
          : phaseStatus(snapshot.phase))
    : 'Reconnecting…');

  if (me.mode) applyMode(me.mode);

  if (els.startBtn) {
    els.startBtn.hidden = !(snapshot.phase === 'ready' && me.canStart && !loading && !idle && !trackPaused);
  }

  if (playMode === 'slide') {
    const ackSeq = Number(me.seq) || 0;
    if (performance.now() - lastInputAt > 600 || ackSeq >= inputSeq) {
      setZone(me.zone);
    }

    target = me.next && Number.isFinite(me.next.zone)
      ? { zone: clamp(me.next.zone, 0, ZONE_COUNT - 1), in: Math.max(0, Number(me.next.in) || 0), receivedAt: performance.now() }
      : null;
    renderTarget();
  } else {
    target = null;
    updateTapNotes(snapshot.phase === 'playing' ? me.notes : [], snapshot.phase !== 'playing');
    renderTarget();
  }

  if (me.judge) flashJudge(me.judge);

  if (idle) {
    els.note.textContent = 'Add a song to the room. The arcade will read it automatically.';
  } else if (loading) {
    els.note.textContent = 'Reading the track and placing notes — this can take a few seconds.';
  } else if (trackPaused) {
    els.note.textContent = 'Start the room track to continue.';
  } else if (snapshot.phase === 'over') {
    els.note.textContent = `Round complete — ${me.score || 0} points.`;
  } else if (snapshot.phase === 'paused') {
    els.note.textContent = 'The host paused the game.';
  } else if (snapshot.phase === 'playing') {
    if (playMode === 'tap') {
      els.note.textContent = '';
    } else {
      els.note.textContent = target ? `Target: ${ZONE_NAMES[target.zone]}` : 'Waiting for the next note…';
    }
  } else {
    els.note.textContent = 'Waiting for the host to start…';
  }
}

function move(direction) {
  if (!joined || !socket || direction === 0 || playMode === 'tap') return;
  const next = wrapZones
    ? (zone + direction + ZONE_COUNT) % ZONE_COUNT
    : clamp(zone + direction, 0, ZONE_COUNT - 1);
  if (next === zone) {
    if (navigator.vibrate) navigator.vibrate(6);
    return;
  }

  setZone(next);
  renderTarget();
  lastInputAt = performance.now();
  inputSeq += 1;
  socket.emit('arcade:input', { direction, seq: inputSeq });
  if (navigator.vibrate) navigator.vibrate(8);
}

function scheduleAutoRetry() {
  clearTimeout(autoRetryTimer);
  autoRetry += 1;
  if (autoRetry > 20) {
    showError('The host screen did not open. Go back to the room and press Arcade again.');
    return;
  }
  els.code.textContent = 'Waiting for the host screen…';
  showError('');
  autoRetryTimer = setTimeout(() => join(true), 1000);
}

function setJoining(value) {
  joining = value;
  els.enter.disabled = value;
  els.enter.textContent = value ? 'Joining…' : 'Join game';
}

function join(silent = false) {
  if (joined || joining) return;
  if (!socket) {
    showError('The game connection is not ready. Reload the page.');
    return;
  }
  if (!code) {
    showError('Open this page from the arcade’s join link.');
    return;
  }

  const name = els.name.value.trim().slice(0, 24);
  if (!name) {
    showError('Enter a name first.');
    els.name.focus();
    return;
  }

  showError('');
  setJoining(true);

  socket.timeout(8_000).emit('arcade:join', { code, clientId, name, mode: playMode }, (error, response) => {
    setJoining(false);
    if (error) {
      if (silent) return scheduleAutoRetry();
      showError('Could not reach the game. Check the link and try again.');
      return;
    }
    if (!response?.ok) {
      if (silent) return scheduleAutoRetry();
      showError(response?.error || 'That game is no longer open.');
      return;
    }

    clearTimeout(autoRetryTimer);
    autoRetry = 0;
    joined = true;
    playerId = response.id || clientId;
    clientId = playerId;
    playerName = response.name || name;
    try {
      sessionStorage.setItem('katebox.play.client', clientId);
      localStorage.setItem('katebox.play.name', playerName);
    } catch {
      // Storage is optional.
    }

    const hue = ((Number(response.colorIndex) || 0) * 67 + 185) % 360;
    const [r, g, b] = hslToRgb(hue, 0.72, 0.72);
    document.documentElement.style.setProperty('--play-rgb', `${r}, ${g}, ${b}`);

    playMode = response.mode === 'tap' ? 'tap' : response.mode === 'slide' ? 'slide' : playMode;
    applyMode(playMode);
    document.body.classList.toggle('play-tap-mode', playMode === 'tap');
    els.playerName.textContent = playerName;
    els.join.hidden = true;
    els.game.hidden = false;
    els.strip.classList.remove('is-dead');
    setZone(2);
    setStatus('Waiting for host…');
    els.note.textContent = 'Connected. Waiting for the host…';

    if (response.state) renderState(response.state);
  });
}

function rejoin() {
  if (!joined) return;
  socket.timeout(8_000).emit('arcade:join', { code, clientId, name: playerName, mode: playMode }, (error, response) => {
    if (error || !response?.ok) {
      joined = false;
      setStatus('Disconnected');
      els.note.textContent = response?.error || 'The game connection was lost.';
      els.strip.classList.add('is-dead');
      return;
    }
    playerId = response.id || playerId;
    playerName = response.name || playerName;
    playMode = response.mode === 'tap' ? 'tap' : response.mode === 'slide' ? 'slide' : playMode;
    applyMode(playMode);
    document.body.classList.toggle('play-tap-mode', playMode === 'tap');
    setStatus('Reconnected');
    if (response.state) renderState(response.state);
  });
}

function startSocket() {
  if (typeof window.io !== 'function') {
    showError('The game socket is unavailable. Reload the page.');
    return;
  }

  socket = window.io({ forceNew: true });

  socket.on('connect', () => {
    setStatus('Connected');
    if (joined) rejoin();
    else if (autoJoin && els.name.value.trim()) join(true);
  });

  socket.on('arcade:state', (snapshot) => {
    if (joined) renderState(snapshot);
  });

  socket.on('arcade:closed', () => {
    joined = false;
    setStatus('Host closed the game');
    els.note.textContent = 'The host ended the game.';
    els.strip.classList.add('is-dead');
    if (els.startBtn) els.startBtn.hidden = true;
  });

  socket.on('arcade:kicked', () => {
    joined = false;
    setStatus('Idle timeout');
    els.note.textContent = 'You were inactive for 30 seconds. Go back to the room and press Arcade to rejoin.';
    els.strip.classList.add('is-dead');
    clearTapNotes();
    if (els.startBtn) els.startBtn.hidden = true;
  });

  socket.on('disconnect', () => {
    if (!joined) return;
    setStatus('Reconnecting…');
    els.note.textContent = 'Connection lost. Trying again…';
  });

  socket.on('connect_error', () => {
    if (!joined) showError('Could not reach the game server.');
    else setStatus('Reconnecting…');
  });
}

function swipeFrom(event) {
  if (!joined || !socket) return;
  const dx = event.clientX - Swipe.startX;
  const dy = event.clientY - Swipe.startY;
  if (Math.abs(dx) < 24 || Math.abs(dx) < Math.abs(dy) * 1.15) return;
  move(dx > 0 ? 1 : -1);
}

const Swipe = { active: false, pointerId: null, startX: 0, startY: 0 };
const Tap = { active: false, pointerId: null, zone: -1 };

function zoneFromClientX(clientX) {
  const rect = els.strip.getBoundingClientRect();
  const pad = 10;
  const width = Math.max(1, rect.width - pad * 2);
  return clamp(Math.floor(((clientX - rect.left - pad) / width) * ZONE_COUNT), 0, ZONE_COUNT - 1);
}

function sendPointer(zone, down) {
  if (!joined || !socket) return;
  socket.emit('arcade:pointer', { zone, down: Boolean(down) });
}

function startTapPointer(event, zone) {
  if (!joined || !socket || playMode !== 'tap') return;
  Tap.active = true;
  Tap.pointerId = event.pointerId;
  Tap.zone = zone;
  try {
    els.strip.setPointerCapture(event.pointerId);
  } catch {
    // Pointer capture is best-effort.
  }
  // Send the press before the tap so the host knows the thumb is down when
  // a slide starts.
  sendPointer(zone, true);
  tapZone(zone);
}

function endTapPointer(event) {
  if (!Tap.active || event.pointerId !== Tap.pointerId) return;
  Tap.active = false;
  sendPointer(Tap.zone, false);
  Tap.zone = -1;
  try {
    els.strip.releasePointerCapture(event.pointerId);
  } catch {
    // Best-effort.
  }
}

els.strip.addEventListener('pointerdown', (event) => {
  if (!joined || playMode === 'tap') return;
  Swipe.active = true;
  Swipe.pointerId = event.pointerId;
  Swipe.startX = event.clientX;
  Swipe.startY = event.clientY;
  try {
    els.strip.setPointerCapture(event.pointerId);
  } catch {
    // Pointer capture is best-effort.
  }
});

els.zones.forEach((element, index) => {
  element.addEventListener('pointerdown', (event) => {
    if (playMode !== 'tap') return;
    event.preventDefault();
    startTapPointer(event, index);
  });
});

els.strip.addEventListener('pointermove', (event) => {
  if (Tap.active && event.pointerId === Tap.pointerId) {
    event.preventDefault();
    const zone = zoneFromClientX(event.clientX);
    if (zone !== Tap.zone) {
      Tap.zone = zone;
      sendPointer(zone, true);
    }
    return;
  }
  if (Swipe.active && event.pointerId === Swipe.pointerId) event.preventDefault();
}, { passive: false });

els.strip.addEventListener('pointerup', (event) => {
  if (Tap.active && event.pointerId === Tap.pointerId) {
    endTapPointer(event);
    return;
  }
  if (!Swipe.active || event.pointerId !== Swipe.pointerId) return;
  Swipe.active = false;
  swipeFrom(event);
});

els.strip.addEventListener('pointercancel', (event) => {
  if (Tap.active && event.pointerId === Tap.pointerId) {
    endTapPointer(event);
  }
  Swipe.active = false;
});

window.addEventListener('keydown', (event) => {
  if (event.repeat) return;
  if (!els.game.hidden) {
    if (event.code === 'ArrowLeft' || event.code === 'KeyA') {
      event.preventDefault();
      move(-1);
      return;
    }
    if (event.code === 'ArrowRight' || event.code === 'KeyD') {
      event.preventDefault();
      move(1);
      return;
    }
  }

  if ((event.code === 'Enter' || event.code === 'NumpadEnter') && !joined && !joining) {
    join();
  }
});

els.enter.addEventListener('click', join);

if (els.startBtn) {
  els.startBtn.addEventListener('click', () => {
    if (!joined || !socket) return;
    socket.emit('arcade:start');
    els.startBtn.hidden = true;
  });
}

els.name.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    join();
  }
});

els.leave.addEventListener('click', () => {
  location.reload();
});

function tick() {
  const now = performance.now();
  if (target) {
    const remaining = Math.max(0, target.in - (now - target.receivedAt) / 1000);
    els.targetFill.style.transform = `scaleX(${clamp(remaining / 2.4, 0, 1)})`;
    renderZoneClasses();
  }

  for (const note of tapNotes.values()) {
    if (note.active) {
      const left = Math.max(0, note.left - (now - note.receivedAt) / 1000);
      const elapsed = note.duration > 0 ? clamp(1 - left / note.duration, 0, 1) : 1;
      let originZone = note.zone;
      if (Array.isArray(note.slideZones) && note.slideZones.length > 1) {
        const path = note.slideZones;
        const segments = path.length - 1;
        const segment = Math.min(segments - 1, Math.max(0, Math.floor(elapsed * segments)));
        const local = elapsed * segments - segment;
        originZone = path[segment] + (path[segment + 1] - path[segment]) * local;
      }
      note.el.style.top = '90%';
      note.el.style.setProperty('--zone', originZone);
      note.el.style.setProperty('--hold', `${clamp((left / 2.2) * 90, 0, 94)}vh`);
      updateSlideVisual(note, elapsed, originZone);
      note.el.classList.add('is-hold', 'is-active');
      note.el.classList.add('is-now');
      continue;
    }
    const remaining = note.in - (now - note.receivedAt) / 1000;
    const progress = 1 - clamp(remaining / 2.2, 0, 1.2);
    note.el.style.top = `${clamp(progress * 90, -4, 94)}%`;
    note.el.style.setProperty('--zone', note.zone);
    note.el.style.setProperty('--hold', `${clamp((note.duration / 2.2) * 90, 0, 94)}vh`);
    updateSlideVisual(note, 0);
    note.el.classList.remove('is-active');
    note.el.classList.toggle('is-now', remaining < 0.2);
  }

  requestAnimationFrame(tick);
}

// iOS Safari can still treat a quick double-tap on a zone as a page zoom,
// even with touch-action: none. Block the gesture and the synthetic
// double-click while leaving normal button taps alone.
for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
  document.addEventListener(type, (event) => event.preventDefault(), { passive: false });
}

document.addEventListener('dblclick', (event) => event.preventDefault(), { passive: false });

let lastZoneTouchEnd = 0;
document.addEventListener('touchend', (event) => {
  if (!(event.target instanceof Element) || !event.target.closest('.play-strip')) return;
  const now = performance.now();
  if (now - lastZoneTouchEnd < 320) event.preventDefault();
  lastZoneTouchEnd = now;
}, { passive: false });

if (els.code) {
  els.code.textContent = code ? `Game ${code}` : 'Game link missing';
}

try {
  const savedName = localStorage.getItem('katebox.play.name');
  if (queryName) els.name.value = queryName;
  else if (savedName) els.name.value = savedName;
} catch {
  if (queryName) els.name.value = queryName;
}

setZone(2);
applyMode(playMode);
startSocket();
requestAnimationFrame(tick);

if (!code) {
  showError('Open this page from the join link shown on the arcade screen.');
} else {
  setTimeout(() => {
    if (!joined) els.name.focus();
  }, 150);
}
