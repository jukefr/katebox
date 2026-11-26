import qrcode from '/vendor/qrcode.mjs';
import {
  $,
  avatarColors,
  copyText,
  formatTime,
  icon,
  initials,
  loadName,
  saveName,
  toast,
  userId,
} from './lib.js';

const code = (location.pathname.match(/^\/r\/([A-Za-z0-9]{4,8})\/?$/) || [])[1]?.toUpperCase() || '';
const identity = { id: userId(), name: loadName() };
const arcadePlayBtn = document.querySelector('#arcade-play');

const els = {
  roomName: $('#room-name'),
  roomCode: $('#room-code'),
  codeChip: $('#code-chip'),
  conn: $('#conn'),
  roomIdentity: $('.room-identity'),
  headerRight: $('.room-header-right'),
  presence: $('#presence'),
  main: $('#room-main'),
  hostBanner: $('#host-banner'),
  hostBannerName: $('#host-banner-name'),
  claimBtn: $('#claim-btn'),
  playerFrame: $('#player-frame'),
  playerMount: $('#youtube-player'),
  playerPlaceholder: $('#player-placeholder'),
  audioStage: $('#audio-stage'),
  audioBackdrop: $('#audio-backdrop'),
  audioArt: $('#audio-art'),
  audioArtWrap: $('#audio-art-wrap'),
  audioSource: $('#audio-source'),
  soundCloudHost: $('#soundcloud-host'),
  soundBtn: $('#sound-btn'),
  playBtn: $('#play-btn'),
  muteBtn: $('#mute-btn'),
  volumeControl: $('#volume-control'),
  volumeSlider: $('#volume-slider'),
  skipBtn: $('#skip-btn'),
  nowTitle: $('#now-title'),
  nowSub: $('#now-sub'),
  nowEyebrow: $('.now-eyebrow'),
  progressRow: $('#progress-row'),
  progressTrack: $('#progress-track'),
  progressFill: $('#progress-fill'),
  timeCurrent: $('#time-current'),
  timeTotal: $('#time-total'),
  queueList: $('#queue-list'),
  queueEmpty: $('#queue-empty'),
  queueCount: $('#queue-count'),
  queueBody: $('.queue-body'),
  shuffleBtn: $('#shuffle-btn'),
  qrInvite: $('#qr-invite'),
  qrCode: $('#qr-code'),
  qrHint: $('#qr-hint'),
  qrLarge: $('#qr-large'),
  qrModal: $('#qr-modal'),
  qrClose: $('#qr-close'),
  qrCopy: $('#qr-copy'),
  qrUrl: $('#qr-url'),
  qrLocalNote: $('#qr-local-note'),
  addForm: $('#add-form'),
  addInput: $('#add-input'),
  addBtn: $('#add-btn'),
  addError: $('#add-error'),
  hostHint: $('#host-hint'),
  notfound: $('#notfound'),
  modal: $('#name-modal'),
  modalTitle: $('#modal-title'),
  modalRoom: $('#modal-room'),
  nameForm: $('#name-form'),
  nameInput: $('#name-input'),
  modalError: $('#modal-error'),
  modalSubmit: $('#modal-submit'),
  modalClose: $('#modal-close'),
};

if (!code) {
  location.replace('/');
}

const socket = io({ autoConnect: false, reconnectionDelayMax: 4000 });

let room = null;
let roomInfo = null;
let joined = false;
let socketStarted = false;
let connected = false;
let nameModalMode = 'join';
let clientRole = null;
let previousQueueIds = new Set();
let firstQueueRender = true;
let queueDragging = false;
let pendingQueueFocus = '';
let shufflePending = false;

let player = null;
let playerReady = false;
let apiPromise = null;
let scApiPromise = null;
let ensuringPlayer = false;
let currentVideoId = null;
let mediaProvider = null;
let scWidget = null;
let scReady = false;
let scPlaying = false;
let scMuted = true;
const VOLUME_KEY = 'katebox:volume';
const storedVolume = localStorage.getItem(VOLUME_KEY);
const parsedVolume = storedVolume === null ? 1 : Number(storedVolume);
let mediaVolume = Number.isFinite(parsedVolume)
  ? Math.max(0, Math.min(1, parsedVolume))
  : 1;
let scPosition = 0;
let scPositionAt = performance.now();
let scDuration = 0;
let currentSoundCloudKey = null;
let scLoadTimer = null;
let scPlaybackConfirmed = false;
let scUserPauseRequested = false;
let suppressSyncUntil = 0;
let hasStarted = false;
let skipGuard = '';
let pendingAudible = false;
let pendingAutoplay = false;
let resumeAfterTakeover = false;
let lastMuted = null;
let lastPlayState = null;
let pillMode = null;
let stuckSince = 0;

let serverOffset = 0;
let clockSynced = false;
let pendingAdd = false;

const isHost = () => Boolean(room && room.hostId === identity.id);

els.audioArt.addEventListener('error', () => {
  els.audioArtWrap.classList.add('is-missing');
});

els.audioBackdrop.addEventListener('error', () => {
  els.audioBackdrop.hidden = true;
});

function cleanName(value) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, 24);
}

function roomInviteUrl() {
  const value = (room?.code || code || '').toUpperCase();
  return value ? `${location.origin}/r/${value}` : location.href;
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

function renderInviteQr() {
  if (!code) return;
  try {
    const url = roomInviteUrl();
    const svg = qrSvgFor(url);
    els.qrCode.innerHTML = svg;
    els.qrLarge.innerHTML = svg;
    els.qrUrl.textContent = url;
    const local = isLocalHost();
    if (els.qrLocalNote) els.qrLocalNote.hidden = !local;
    if (els.qrHint) {
      els.qrHint.textContent = local ? 'Use a network or public address' : 'Tap to enlarge';
      els.qrHint.classList.toggle('is-warning', local);
    }
  } catch {
    els.qrInvite.hidden = true;
  }
}

function applyRoomInfo(info) {
  if (!info) return;
  roomInfo = { ...roomInfo, ...info };
  els.roomName.textContent = info.name || 'Watch party';
  els.roomCode.textContent = info.code || code;
  document.title = `${info.name || 'Watch party'} · Katebox`;
}

function showNotFound() {
  joined = false;
  els.main.hidden = true;
  els.notfound.hidden = false;
  els.modal.hidden = true;
  if (els.roomIdentity) els.roomIdentity.hidden = true;
  if (els.headerRight) els.headerRight.hidden = true;
  document.title = 'Room not found · Katebox';
  if (socketStarted) socket.disconnect();
  if (els.qrModal) els.qrModal.hidden = true;
}

function setConnection(state) {
  const live = state === 'live';
  connected = live;
  els.conn.classList.toggle('is-live', live);
  els.conn.classList.toggle('is-reconnecting', !live);
  els.conn.title = live
    ? 'Connected — updates are live'
    : state === 'connecting'
      ? 'Connecting to the room…'
      : 'Reconnecting to the room…';
  const label = els.conn.querySelector('.conn-label');
  if (label) label.textContent = live ? 'Live' : state === 'connecting' ? 'Connecting' : 'Reconnecting';
  els.addBtn.disabled = !live;
  els.addInput.disabled = !live;
  els.claimBtn.disabled = !live;
  els.shuffleBtn.disabled = !live;
}

function syncClock(serverTime) {
  if (!Number.isFinite(serverTime)) return;
  const sample = serverTime - Date.now();
  if (!clockSynced) {
    serverOffset = sample;
    clockSynced = true;
  } else {
    serverOffset = serverOffset * 0.8 + sample * 0.2;
  }
}

function serverNow() {
  return Date.now() + serverOffset;
}

function targetPosition() {
  const pb = room?.playback;
  if (!pb) return 0;
  const elapsed = pb.playing ? Math.max(0, (serverNow() - pb.at) / 1000) : 0;
  return Math.max(0, (Number(pb.position) || 0) + elapsed);
}

/* ------------------------------------------------------------------ */
/* media helpers                                                       */
/* ------------------------------------------------------------------ */

function isSoundCloudMedia() {
  return mediaProvider === 'soundcloud';
}

function isYouTubeMedia() {
  return mediaProvider === 'youtube';
}

function mediaKeyFor(item) {
  if (!item) return '';
  return `${item.provider || 'youtube'}:${item.sourceId || item.videoId || ''}`;
}

function currentMediaKey() {
  if (mediaProvider === 'soundcloud') return `soundcloud:${currentSoundCloudKey || ''}`;
  if (mediaProvider === 'youtube') return `youtube:${currentVideoId || ''}`;
  return '';
}

function setSoundCloudPosition(value, force = false) {
  const next = Math.max(0, Number(value) || 0);
  if (!force && scPlaying) {
    const current = scPosition + (performance.now() - scPositionAt) / 1000;
    // PLAY_PROGRESS can arrive with a stale position while the widget is
    // buffering. Ignore those outliers; real seeks go through mediaSeek()
    // or onSoundCloudSeek(), which force the update.
    if (next < current - 1.0) return false;
    if (next > current + 4.0) return false;
  }
  scPosition = next;
  scPositionAt = performance.now();
  return true;
}

function mediaTime() {
  if (isSoundCloudMedia()) {
    if (!scPlaying) return scPosition || 0;
    return Math.max(0, scPosition + (performance.now() - scPositionAt) / 1000);
  }
  if (!playerReady || !player) return 0;
  try {
    return player.getCurrentTime() || 0;
  } catch {
    return 0;
  }
}

function mediaDuration() {
  if (isSoundCloudMedia()) return scDuration || 0;
  if (!playerReady || !player) return 0;
  try {
    return player.getDuration() || 0;
  } catch {
    return 0;
  }
}

function mediaPlaying() {
  if (isSoundCloudMedia()) return scPlaying;
  if (!playerReady || !player) return false;
  try {
    return player.getPlayerState() === 1;
  } catch {
    return false;
  }
}

function mediaState() {
  if (isSoundCloudMedia()) return scPlaying ? 1 : (hasStarted ? 2 : -1);
  if (!playerReady || !player) return -1;
  try {
    return player.getPlayerState();
  } catch {
    return -1;
  }
}

function volumePercent() {
  return Math.round(Math.max(0, Math.min(1, mediaVolume)) * 100);
}

function saveVolume() {
  try {
    localStorage.setItem(VOLUME_KEY, String(mediaVolume));
  } catch {
    // Storage can be unavailable in private mode.
  }
}

function setVolumeControlVisible(visible) {
  if (els.volumeControl) els.volumeControl.hidden = !visible;
  if (els.muteBtn) els.muteBtn.hidden = !visible;
}

function updateVolumeControl() {
  if (!els.volumeSlider) return;
  els.volumeSlider.value = String(volumePercent());
  els.volumeSlider.style.setProperty('--volume-fill', `${volumePercent()}%`);
}

function mediaMuted() {
  if (isSoundCloudMedia()) return scMuted;
  if (!playerReady || !player) return true;
  try {
    return player.isMuted();
  } catch {
    return true;
  }
}

function mediaSetMuted(muted) {
  const value = Boolean(muted);
  // Clicking unmute when the slider is at zero should restore an audible
  // level instead of silently staying silent.
  if (!value && mediaVolume <= 0) {
    mediaVolume = 1;
    saveVolume();
  }
  pendingAudible = !value;

  if (isSoundCloudMedia()) {
    scMuted = value;
    if (scReady && scWidget) {
      try {
        scWidget.setVolume(value ? 0 : volumePercent());
      } catch {
        // The widget may still be loading.
      }
    }
    updateVolumeControl();
    updatePlayerChrome();
    return;
  }

  if (!playerReady || !player) return;
  try {
    if (value) {
      player.mute();
    } else {
      player.unMute();
      player.setVolume(volumePercent());
    }
  } catch {
    return;
  }
  updateVolumeControl();
  updatePlayerChrome();
}

function mediaSetVolume(level) {
  mediaVolume = Math.max(0, Math.min(1, Number(level) || 0));
  saveVolume();
  pendingAudible = mediaVolume > 0;

  if (isSoundCloudMedia()) {
    scMuted = mediaVolume <= 0;
    if (scReady && scWidget) {
      try {
        scWidget.setVolume(volumePercent());
      } catch {
        // The widget may still be loading.
      }
    }
    updateVolumeControl();
    updatePlayerChrome();
    return;
  }

  if (!playerReady || !player) return;
  try {
    player.setVolume(volumePercent());
    if (mediaVolume <= 0) player.mute();
    else player.unMute();
  } catch {
    return;
  }
  updateVolumeControl();
  updatePlayerChrome();
}

function mediaPlay() {
  if (isSoundCloudMedia()) {
    if (scReady && scWidget) {
      try {
        scWidget.play();
      } catch {
        // Ignore; the play prompt stays available.
      }
    }
    return;
  }
  if (playerReady && player) {
    try {
      player.playVideo();
    } catch {
      // Ignore.
    }
  }
}

function mediaPause() {
  if (isSoundCloudMedia()) {
    if (scReady && scWidget) {
      try {
        scWidget.pause();
      } catch {
        // Ignore.
      }
    }
    return;
  }
  if (playerReady && player) {
    try {
      player.pauseVideo();
    } catch {
      // Ignore.
    }
  }
}

function mediaSeek(seconds) {
  const value = Math.max(0, Number(seconds) || 0);
  if (isSoundCloudMedia()) {
    if (!scReady || !scWidget) return;
    setSoundCloudPosition(value, true);
    try {
      scWidget.seekTo(Math.round(value * 1000));
    } catch {
      return;
    }
    updateProgress();
    return;
  }
  if (!playerReady || !player) return;
  try {
    player.seekTo(value, true);
  } catch {
    // Ignore.
  }
}

function hideAudioStage() {
  els.audioStage.hidden = true;
  els.playerFrame.classList.remove('is-audio');
  els.soundCloudHost.replaceChildren();
  if (els.playerMount) els.playerMount.hidden = false;
}

function showAudioStage(item) {
  els.audioStage.hidden = false;
  els.playerFrame.classList.add('is-audio');
  els.playerMount.hidden = true;
  els.playerPlaceholder.classList.add('is-hidden');

  const artwork = item.thumbnail || '';
  els.audioArtWrap.classList.toggle('is-missing', !artwork);
  els.audioBackdrop.hidden = !artwork;
  els.audioArt.alt = artwork ? `${item.title || 'Track'} artwork` : '';

  if (artwork) {
    if (els.audioArt.getAttribute('src') !== artwork) els.audioArt.src = artwork;
    if (els.audioBackdrop.getAttribute('src') !== artwork) els.audioBackdrop.src = artwork;
  } else {
    els.audioArt.removeAttribute('src');
    els.audioBackdrop.removeAttribute('src');
  }

  els.audioSource.href = item.sourceUrl || '#';
  els.audioSource.hidden = !item.sourceUrl;
  els.soundCloudHost.replaceChildren();
}

/* ------------------------------------------------------------------ */
/* boot                                                                */
/* ------------------------------------------------------------------ */

async function boot() {
  if (!code) return;
  applyRoomInfo({ code, name: 'Watch party' });
  setConnection('connecting');

  let info = null;
  try {
    const response = await fetch(`/api/rooms/${code}`, { headers: { accept: 'application/json' } });
    if (response.status === 404) {
      showNotFound();
      return;
    }
    if (response.ok) info = await response.json();
  } catch {
    // The socket connection below will surface a useful error if the
    // server is unreachable.
  }

  if (info && info.exists === false) {
    showNotFound();
    return;
  }
  if (info) applyRoomInfo(info);

  if (!identity.name) {
    openNameModal('join');
  } else {
    startSocket();
  }
}

function openNameModal(mode) {
  nameModalMode = mode;
  els.modal.hidden = false;
  els.modalError.hidden = true;
  els.modalTitle.textContent = mode === 'edit' ? 'Change your name' : 'Join the party';
  els.modalRoom.textContent = roomInfo?.name || room?.name || 'this room';
  els.modalSubmit.textContent = mode === 'edit' ? 'Save name' : 'Join room';
  els.nameInput.value = identity.name || '';
  setTimeout(() => {
    els.nameInput.focus();
    els.nameInput.select();
  }, 60);
}

els.nameForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const name = cleanName(els.nameInput.value);
  if (!name) {
    els.modalError.textContent = 'Please enter a name.';
    els.modalError.hidden = false;
    els.nameInput.focus();
    return;
  }

  identity.name = name;
  saveName(name);
  els.modal.hidden = true;

  if (nameModalMode === 'edit') {
    if (joined) {
      socket.timeout(8000).emit('user:rename', { name }, (error, response) => {
        if (error) toast('Could not save your name. Try again.', { error: true });
        else if (!response?.ok) toast(response?.error || 'Could not save your name.', { error: true });
      });
    } else {
      startSocket();
    }
    return;
  }

  startSocket();
});

els.nameInput.addEventListener('input', () => {
  els.modalError.hidden = true;
});

function closeNameModal() {
  if (nameModalMode === 'join' && !joined) {
    location.href = '/';
    return;
  }
  els.modal.hidden = true;
}

els.modalClose.addEventListener('click', closeNameModal);

els.modal.addEventListener('click', (event) => {
  if (event.target === els.modal) closeNameModal();
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !els.modal.hidden) closeNameModal();
});

function startSocket() {
  if (socketStarted) {
    if (!socket.connected) socket.connect();
    return;
  }
  socketStarted = true;
  socket.connect();
}

/* ------------------------------------------------------------------ */
/* socket                                                              */
/* ------------------------------------------------------------------ */

socket.on('connect', () => {
  setConnection('live');
  socket.emit('join', { code, userId: identity.id, name: identity.name }, (response) => {
    if (!response?.ok) {
      showNotFound();
      return;
    }
    handleJoined(response.state);
  });
});

socket.on('disconnect', () => {
  setConnection('reconnecting');
});

socket.on('connect_error', () => {
  setConnection('reconnecting');
});

socket.on('state', (state) => {
  if (!joined || !state) return;
  room = state;
  syncClock(state.serverTime);
  render();
});

socket.on('playback', (playback) => {
  if (!room || !joined) return;
  room.playback = {
    playing: Boolean(playback?.playing),
    position: Number(playback?.position) || 0,
    at: Number(playback?.at) || Date.now(),
  };
  syncClock(playback?.serverTime);
  applyRemotePlayback();
  updatePlayerChrome();
  updateProgress();
  renderNow();
});

socket.on('arcade:launch', (payload) => {
  if (!joined) return;
  if (isHost()) {
    const open = () => {
      if (typeof window.KateboxArcade?.open === 'function') window.KateboxArcade.open();
      else setTimeout(open, 120);
    };
    open();
    toast(`${payload?.byName || 'Someone'} started the arcade.`);
  } else {
    toast('Arcade started — hit Play to join.');
  }
});

socket.on('notice', (notice) => {
  if (!notice?.message) return;
  // The new host gets their own, friendlier toast from the role change.
  if (notice.message.startsWith(`${identity.name} is now the host`)
    || notice.message.startsWith(`${identity.name} took over`)) return;
  toast(notice.message);
});

function handleJoined(state) {
  joined = true;
  room = state;
  syncClock(state.serverTime);
  applyRoomInfo({ code: state.code, name: state.name });
  render();

  // If the host's socket blipped, their player may have kept playing.
  // Reporting the real state puts the room back in sync immediately.
  if (isHost() && playerReady) {
    if (mediaPlaying()) reportPlayback(true);
    else if (hasStarted) reportPlayback(false);
  }
}

/* ------------------------------------------------------------------ */
/* rendering                                                           */
/* ------------------------------------------------------------------ */

function render() {
  if (!room) return;
  renderPresence();
  renderNow();
  renderQueue();
  renderShuffle();
  renderHostUi();
  renderBanner();

  const role = isHost() ? 'host' : 'guest';
  const roleChanged = clientRole !== null && clientRole !== role;
  clientRole = role;

  const item = room.nowPlaying;
  const providerChanged = Boolean(item && mediaProvider && item.provider !== mediaProvider);
  const keyChanged = Boolean(item && mediaProvider
    && item.provider === mediaProvider
    && mediaKeyFor(item) !== currentMediaKey());

  if (item?.provider === 'soundcloud' && (mediaProvider !== 'soundcloud' || els.audioStage.hidden)) {
    showAudioStage(item);
  }

  if (roleChanged || providerChanged || (keyChanged && !playerReady)) {
    const takeover = isHost() && resumeAfterTakeover;
    if (takeover && !item) resumeAfterTakeover = false;
    rebuildPlayer();
    if (roleChanged && isHost()) {
      toast(takeover
        ? 'You are the host now — playback is back on.'
        : 'You are the host now — press play to keep the party going.');
    }
  } else if (!item) {
    clearPlayer();
  } else if (playerReady) {
    syncPlayer();
  } else {
    ensurePlayer();
  }

  updateProgress();
  updatePlayerChrome();
}

function renderPresence() {
  const parts = [...(room.participants || [])];
  const host = parts.find((p) => p.isHost);
  const ordered = host ? [host, ...parts.filter((p) => p !== host)] : parts;
  const max = window.innerWidth <= 480 ? 2 : 5;
  const visible = ordered.slice(0, max);

  els.presence.replaceChildren();
  els.presence.title = ordered.map((p) => `${p.name}${p.isHost ? ' (host)' : ''}`).join(', ');

  for (const person of visible) {
    const self = person.id === identity.id;
    const node = document.createElement(self ? 'button' : 'span');
    node.className = `avatar${self ? ' is-self' : ''}`;
    if (self) node.type = 'button';
    const colors = avatarColors(person.name);
    node.style.setProperty('--avatar-bg', colors.bg);
    node.style.setProperty('--avatar-fg', colors.fg);
    node.textContent = initials(person.name);
    node.title = `${person.name}${person.isHost ? ' · host' : ''}${self ? ' (you) — click to change your name' : ''}`;

    if (person.isHost) {
      const crown = document.createElement('span');
      crown.className = 'crown';
      crown.innerHTML = icon('crown', 8);
      node.append(crown);
    }

    if (self) {
      node.addEventListener('click', () => openNameModal('edit'));
    } else {
      node.setAttribute('aria-hidden', 'true');
    }
    els.presence.append(node);
  }

  if (ordered.length > visible.length) {
    const more = document.createElement('span');
    more.className = 'avatar is-more';
    more.textContent = `+${ordered.length - visible.length}`;
    more.title = ordered.slice(visible.length).map((p) => p.name).join(', ');
    els.presence.append(more);
  }
}

function renderNow() {
  const item = room.nowPlaying;
  const host = isHost();

  if (!item) {
    els.nowTitle.textContent = 'Nothing playing yet';
    els.nowSub.textContent = 'Add a link to get the party started.';
    els.nowEyebrow.classList.remove('is-live');
    els.progressRow.hidden = true;
    setVolumeControlVisible(false);
    els.playBtn.hidden = true;
    els.soundBtn.hidden = true;
    els.playerPlaceholder.classList.remove('is-hidden');
    document.title = `${room.name} · Katebox`;
    return;
  }

  els.nowTitle.textContent = item.title || (item.provider === 'soundcloud' ? 'SoundCloud track' : 'YouTube video');
  els.nowEyebrow.classList.add('is-live');
  const meta = [];
  if (item.provider === 'soundcloud') meta.push('SoundCloud');
  if (item.author) meta.push(item.author);
  meta.push(`added by ${item.addedByName || 'someone'}`);
  if (!host && !room.participants.some((p) => p.isHost)) meta.push('host offline');
  els.nowSub.textContent = meta.join(' · ');
  els.progressRow.hidden = false;
  setVolumeControlVisible(playerReady);
  els.playBtn.hidden = !host || !playerReady;
  document.title = `${item.title} · ${room.name}`;
}

function renderShuffle() {
  const enabled = Boolean(room?.shuffle);
  els.shuffleBtn.classList.toggle('is-active', enabled);
  els.shuffleBtn.setAttribute('aria-pressed', enabled ? 'true' : 'false');
  els.shuffleBtn.title = enabled ? 'Turn off shuffle' : 'Shuffle the queue';
  const label = els.shuffleBtn.querySelector('span');
  if (label) label.textContent = enabled ? 'Shuffled' : 'Shuffle';
}

function renderHostUi() {
  const host = isHost();
  els.skipBtn.hidden = !host || !room.nowPlaying;
  els.hostHint.textContent = host
    ? 'You control playback.'
    : room.participants.some((p) => p.isHost)
      ? 'The host controls playback.'
      : 'Waiting for a host to take over.';
}

function renderBanner() {
  const hostOnline = room.participants.some((p) => p.isHost);
  const show = joined && !hostOnline;
  els.hostBanner.hidden = !show;
  if (show) {
    els.hostBannerName.textContent = room.hostName || 'The host';
    els.claimBtn.hidden = isHost();
  }
}

function renderQueue() {
  if (queueDragging) return;

  const items = room.queue || [];
  const host = isHost();
  const scroll = els.queueBody.scrollTop;
  const fragment = document.createDocumentFragment();

  items.forEach((item, index) => {
    const isNew = !firstQueueRender && !previousQueueIds.has(item.id);
    fragment.append(buildQueueItem(item, index, isNew, host));
  });

  els.queueList.replaceChildren(fragment);
  els.queueList.hidden = items.length === 0;
  els.queueEmpty.hidden = items.length > 0;
  els.queueCount.textContent = items.length === 0
    ? (room.nowPlaying ? 'Nothing queued yet' : 'No videos yet')
    : `${items.length} waiting`;
  els.queueBody.scrollTop = scroll;

  previousQueueIds = new Set(items.map((item) => item.id));
  firstQueueRender = false;

  if (pendingQueueFocus) {
    const target = [...els.queueList.querySelectorAll('.queue-item')]
      .find((node) => node.dataset.id === pendingQueueFocus);
    pendingQueueFocus = '';
    if (target) {
      const handle = target.querySelector('.q-drag');
      if (handle) requestAnimationFrame(() => handle.focus());
    }
  }
}

function buildQueueItem(item, index, isNew, host) {
  const li = document.createElement('li');
  li.className = `queue-item${isNew ? ' is-new' : ''}`;
  li.dataset.id = item.id;

  const drag = document.createElement('button');
  drag.className = 'q-drag';
  drag.type = 'button';
  drag.title = 'Drag to reorder';
  drag.setAttribute('aria-label', `Reorder ${item.title || 'queue item'}. Use the up and down arrow keys to move it.`);
  drag.innerHTML = icon('grip', 14);

  const number = document.createElement('span');
  number.className = 'q-index';
  number.textContent = String(index + 1).padStart(2, '0');

  const thumb = document.createElement('div');
  thumb.className = 'q-thumb';
  thumb.title = 'Drag to reorder';
  const fallbackThumb = item.provider === 'youtube' && item.sourceId
    ? `https://i.ytimg.com/vi/${encodeURIComponent(item.sourceId)}/mqdefault.jpg`
    : '';
  const artwork = item.thumbnail || fallbackThumb;
  if (artwork) {
    const image = document.createElement('img');
    image.src = artwork;
    image.alt = '';
    image.draggable = false;
    image.loading = 'lazy';
    image.decoding = 'async';
    image.addEventListener('error', () => image.remove(), { once: true });
    thumb.append(image);
  }
  const thumbPlay = document.createElement('span');
  thumbPlay.className = 'q-thumb-play';
  thumbPlay.innerHTML = icon('play', 9);
  thumb.append(thumbPlay);
  if (item.provider === 'soundcloud') {
    const source = document.createElement('span');
    source.className = 'q-source';
    source.title = 'SoundCloud';
    source.innerHTML = icon('cloud', 9);
    thumb.append(source);
  }

  const text = document.createElement('div');
  text.className = 'q-text';
  const title = document.createElement('p');
  title.className = 'q-title';
  title.textContent = item.title || (item.provider === 'soundcloud' ? 'SoundCloud track' : 'YouTube video');
  title.title = item.title || '';
  const meta = document.createElement('p');
  meta.className = 'q-meta';
  const sourceLabel = item.provider === 'soundcloud' ? 'SoundCloud · ' : '';
  meta.textContent = `${sourceLabel}${item.author ? `${item.author} · ` : ''}added by ${item.addedByName || 'someone'}`;
  text.append(title, meta);

  const actions = document.createElement('div');
  actions.className = 'q-actions';

  if (host) {
    const play = document.createElement('button');
    play.className = 'q-action';
    play.type = 'button';
    play.dataset.action = 'play';
    play.title = 'Play this now';
    play.setAttribute('aria-label', `Play ${item.title || 'video'} now`);
    play.innerHTML = icon('play', 13);
    actions.append(play);
  }

  if (host || item.addedBy === identity.id) {
    const remove = document.createElement('button');
    remove.className = 'q-action q-action--remove';
    remove.type = 'button';
    remove.dataset.action = 'remove';
    remove.title = 'Remove from queue';
    remove.setAttribute('aria-label', `Remove ${item.title || 'video'} from queue`);
    remove.innerHTML = icon('close', 13);
    actions.append(remove);
  }

  li.append(drag, number, thumb, text, actions);
  return li;
}

els.queueList.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const itemId = button.closest('.queue-item')?.dataset.id;
  if (!itemId) return;

  if (button.dataset.action === 'play') {
    socket.timeout(8000).emit('queue:play', { itemId }, (error, response) => {
      if (error) toast('The server did not answer. Try again.', { error: true });
      else if (!response?.ok) toast(response?.error || 'Could not play that item.', { error: true });
    });
  } else if (button.dataset.action === 'remove') {
    socket.timeout(8000).emit('queue:remove', { itemId }, (error, response) => {
      if (error) toast('The server did not answer. Try again.', { error: true });
      else if (!response?.ok) toast(response?.error || 'Could not remove that item.', { error: true });
    });
  }
});

function commitQueueOrder(order, { focusId = '' } = {}) {
  if (!room || queueDragging) return;

  const previous = room.queue.slice();
  const byId = new Map(previous.map((item) => [item.id, item]));
  const next = order.map((id) => byId.get(id));
  if (next.length !== previous.length || next.some((item) => !item)) {
    renderQueue();
    return;
  }

  room.queue = next;
  if (focusId) pendingQueueFocus = focusId;

  socket.timeout(8000).emit('queue:reorder', { order }, (error, response) => {
    if (!error && response?.ok) return;
    room.queue = previous;
    if (focusId) pendingQueueFocus = focusId;
    renderQueue();
    toast(error
      ? 'The server did not answer. Try again.'
      : (response?.error || 'Could not reorder the queue.'), { error: true });
  });
}

els.queueList.addEventListener('keydown', (event) => {
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
  const handle = event.target.closest('.q-drag');
  if (!handle || queueDragging || !room) return;
  event.preventDefault();

  const itemId = handle.closest('.queue-item')?.dataset.id;
  const index = room.queue.findIndex((item) => item.id === itemId);
  const nextIndex = index + (event.key === 'ArrowUp' ? -1 : 1);
  if (index < 0 || nextIndex < 0 || nextIndex >= room.queue.length) return;

  const order = room.queue.map((item) => item.id);
  [order[index], order[nextIndex]] = [order[nextIndex], order[index]];
  commitQueueOrder(order, { focusId: itemId });
});

els.shuffleBtn.addEventListener('click', () => {
  if (!joined || !room || shufflePending) return;
  shufflePending = true;
  els.shuffleBtn.disabled = true;

  socket.timeout(8000).emit('queue:shuffle', { enabled: !room.shuffle }, (error, response) => {
    shufflePending = false;
    els.shuffleBtn.disabled = !connected;
    if (error) toast('The server did not answer. Try again.', { error: true });
    else if (!response?.ok) toast(response?.error || 'Could not shuffle the queue.', { error: true });
  });
});

if (window.Sortable) {
  window.Sortable.create(els.queueList, {
    animation: 160,
    handle: '.q-drag, .q-thumb',
    draggable: '.queue-item',
    ghostClass: 'queue-ghost',
    chosenClass: 'queue-chosen',
    dragClass: 'queue-drag',
    fallbackOnBody: true,
    delayOnTouchOnly: true,
    delay: 80,
    touchStartThreshold: 2,
    fallbackTolerance: 4,
    scroll: true,
    scrollSensitivity: 70,
    scrollSpeed: 14,
    bubbleScroll: true,
    onStart: () => {
      queueDragging = true;
    },
    onEnd: (event) => {
      queueDragging = false;
      if (event.oldIndex === event.newIndex) {
        renderQueue();
        return;
      }

      const order = [...els.queueList.querySelectorAll('.queue-item')].map((node) => node.dataset.id);
      const current = room?.queue || [];
      const ids = new Set(current.map((item) => item.id));
      if (order.length !== current.length || order.some((id) => !ids.has(id))) {
        renderQueue();
        return;
      }

      commitQueueOrder(order);
    },
  });
}

/* ------------------------------------------------------------------ */
/* queue actions                                                       */
/* ------------------------------------------------------------------ */

els.addInput.addEventListener('input', () => {
  els.addError.hidden = true;
});

els.addForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (pendingAdd) return;
  if (!joined || !connected) {
    showAddError('Still reconnecting. Give it a second…');
    return;
  }

  const url = els.addInput.value.trim();
  if (!url) {
    els.addInput.focus();
    return;
  }

  pendingAdd = true;
  els.addError.hidden = true;
  els.addBtn.classList.add('is-loading');

  socket.timeout(20000).emit('queue:add', { url }, (error, response) => {
    pendingAdd = false;
    els.addBtn.classList.remove('is-loading');

    if (error) {
      showAddError('The server took too long. Check your connection and try again.');
      return;
    }
    if (!response?.ok) {
      showAddError(response?.error || 'Could not add that link.');
      els.addInput.focus();
      return;
    }

    els.addInput.value = '';
    els.addInput.focus();
    toast('Added to the queue.');
  });
});

function showAddError(message) {
  els.addError.textContent = message;
  els.addError.hidden = false;
}

els.codeChip.addEventListener('click', async () => {
  const ok = await copyText(room?.code || code);
  toast(ok ? 'Room code copied.' : 'Could not copy the room code.', { error: !ok });
});

let qrPreviousFocus = null;

function openQrModal() {
  if (!els.qrLarge.innerHTML) renderInviteQr();
  qrPreviousFocus = document.activeElement;
  els.qrModal.hidden = false;
  setTimeout(() => els.qrClose.focus(), 50);
}

function closeQrModal() {
  els.qrModal.hidden = true;
  if (qrPreviousFocus && typeof qrPreviousFocus.focus === 'function') {
    qrPreviousFocus.focus();
  }
  qrPreviousFocus = null;
}

if (arcadePlayBtn) {
  arcadePlayBtn.addEventListener('click', () => {
    if (!room || !joined) return;
    if (isHost()) {
      if (typeof window.KateboxArcade?.open === 'function') {
        window.KateboxArcade.open();
      } else {
        toast('The arcade is still loading. Try again in a moment.');
      }
      return;
    }

    const target = `/play/${encodeURIComponent(room.code)}?name=${encodeURIComponent(identity.name)}&auto=1`;
    socket.timeout(6000).emit('arcade:launch', {}, (error, response) => {
      if (error) {
        toast('Could not reach the host screen. Try again.');
        return;
      }
      if (!response?.ok) {
        toast(response?.error || 'The host is offline right now.');
        return;
      }
      location.href = target;
    });
  });
}

els.qrInvite.addEventListener('click', openQrModal);
els.qrClose.addEventListener('click', closeQrModal);

els.qrModal.addEventListener('click', (event) => {
  if (event.target === els.qrModal) closeQrModal();
});

els.qrCopy.addEventListener('click', async () => {
  const ok = await copyText(roomInviteUrl());
  toast(ok ? 'Invite link copied.' : 'Could not copy — the link is in your address bar.', { error: !ok });
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !els.qrModal.hidden) closeQrModal();
});

els.skipBtn.addEventListener('click', () => {
  socket.timeout(8000).emit('playback:skip', {}, (error, response) => {
    if (error) toast('The server did not answer. Try again.', { error: true });
    else if (!response?.ok) toast(response?.error || 'Could not skip.', { error: true });
  });
});

els.claimBtn.addEventListener('click', () => {
  els.claimBtn.disabled = true;
  resumeAfterTakeover = true;
  socket.timeout(8000).emit('host:claim', {}, (error, response) => {
    els.claimBtn.disabled = false;
    if (error || !response?.ok) {
      resumeAfterTakeover = false;
      toast(error ? 'The server did not answer. Try again.' : (response?.error || 'Could not take over.'), { error: true });
    }
  });
});

els.muteBtn.addEventListener('click', () => {
  if (!playerReady) return;
  mediaSetMuted(!mediaMuted());
});

if (els.volumeSlider) {
  els.volumeSlider.addEventListener('input', () => {
    mediaSetVolume(Number(els.volumeSlider.value) / 100);
  });
  updateVolumeControl();
}

els.soundBtn.addEventListener('click', () => {
  if (!playerReady) return;
  mediaSetMuted(false);
  if (room?.playback?.playing) {
    const target = targetPosition();
    if (Math.abs(mediaTime() - target) > 1.5) mediaSeek(target);
    mediaPlay();
  }
  stuckSince = 0;
  updatePlayerChrome();
});

els.playBtn.addEventListener('click', () => {
  if (!isHost() || !playerReady) return;
  if (mediaPlaying()) {
    const pausedSoundCloud = isSoundCloudMedia();
    if (pausedSoundCloud) scUserPauseRequested = true;
    mediaPause();
    if (pausedSoundCloud) {
      setTimeout(() => {
        if (isHost() && !scPlaying) reportPlayback(false);
      }, 250);
    }
  } else {
    mediaPlay();
  }
  setTimeout(() => {
    updatePlayerChrome();
    updateProgress();
  }, 150);
});

els.progressTrack.addEventListener('click', (event) => {
  if (!isHost() || !playerReady) return;
  const duration = mediaDuration();
  if (!duration) return;
  const rect = els.progressTrack.getBoundingClientRect();
  if (!rect.width) return;
  const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
  mediaSeek(duration * ratio);
  updateProgress();
  setTimeout(() => {
    if (isHost()) reportPlayback(mediaPlaying());
  }, 250);
});

els.progressTrack.addEventListener('keydown', (event) => {
  if (!isHost() || !playerReady) return;
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  event.preventDefault();
  const duration = mediaDuration();
  if (!duration) return;
  const delta = event.key === 'ArrowRight' ? 5 : -5;
  mediaSeek(Math.min(duration, Math.max(0, mediaTime() + delta)));
  updateProgress();
  setTimeout(() => {
    if (isHost()) reportPlayback(mediaPlaying());
  }, 250);
});

/* ------------------------------------------------------------------ */
/* media players                                                       */
/* ------------------------------------------------------------------ */
/* YouTube player                                                      */
/* ------------------------------------------------------------------ */

function loadYouTubeApi() {
  if (window.YT?.Player) return Promise.resolve();
  if (apiPromise) return apiPromise;

  apiPromise = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      apiPromise = null;
      reject(new Error('YouTube player API timed out'));
    }, 15000);

    const ready = () => {
      clearTimeout(timeout);
      resolve();
    };

    const previous = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (typeof previous === 'function') previous();
      ready();
    };

    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.async = true;
    script.onerror = () => {
      clearTimeout(timeout);
      apiPromise = null;
      reject(new Error('YouTube player API failed to load'));
    };
    document.head.append(script);
  });

  return apiPromise;
}

function loadSoundCloudApi() {
  if (window.SC?.Widget) return Promise.resolve();
  if (scApiPromise) return scApiPromise;

  scApiPromise = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      scApiPromise = null;
      reject(new Error('SoundCloud player API timed out'));
    }, 15000);

    const script = document.createElement('script');
    script.src = 'https://w.soundcloud.com/player/api.js';
    script.async = true;
    script.onload = () => {
      clearTimeout(timeout);
      if (window.SC?.Widget) {
        resolve();
      } else {
        scApiPromise = null;
        reject(new Error('SoundCloud player API did not initialise'));
      }
    };
    script.onerror = () => {
      clearTimeout(timeout);
      scApiPromise = null;
      reject(new Error('SoundCloud player API failed to load'));
    };
    document.head.append(script);
  });

  return scApiPromise;
}

async function ensurePlayer() {
  if (!joined || !room?.nowPlaying || player || scWidget || ensuringPlayer) return;
  const provider = room.nowPlaying.provider;

  ensuringPlayer = true;
  try {
    if (provider === 'soundcloud') await loadSoundCloudApi();
    else await loadYouTubeApi();
  } catch {
    ensuringPlayer = false;
    toast(
      provider === 'soundcloud'
        ? 'The SoundCloud player could not load. Check your connection.'
        : 'The YouTube player could not load. Check your connection.',
      { error: true },
    );
    return;
  }
  ensuringPlayer = false;

  if (!joined || !room?.nowPlaying) return;
  try {
    if (room.nowPlaying.provider === 'soundcloud') {
      if (!scWidget) createSoundCloudPlayer(room.nowPlaying);
    } else if (!player) {
      createYouTubePlayer();
    }
  } catch {
    toast('The player could not start. Try skipping this one.', { error: true });
  }
}

function createYouTubePlayer() {
  const item = room.nowPlaying;
  if (!item) return;

  const host = isHost();
  mediaProvider = 'youtube';
  hideAudioStage();
  els.playerMount.hidden = false;
  els.playerMount.replaceChildren();
  const mount = document.createElement('div');
  mount.id = 'yt-player';
  els.playerMount.append(mount);

  currentVideoId = item.sourceId;
  playerReady = false;
  hasStarted = false;
  lastMuted = null;
  lastPlayState = null;
  pillMode = null;
  stuckSince = 0;

  const shouldPlay = Boolean(room.playback?.playing || (resumeAfterTakeover && isHost()));
  if (resumeAfterTakeover && host) resumeAfterTakeover = false;
  pendingAutoplay = shouldPlay;
  const start = Math.max(0, Math.floor(targetPosition()));
  player = new window.YT.Player('yt-player', {
    width: '100%',
    height: '100%',
    videoId: item.sourceId,
    playerVars: {
      autoplay: shouldPlay ? 1 : 0,
      mute: 1,
      start,
      controls: host ? 1 : 0,
      disablekb: host ? 0 : 1,
      modestbranding: 1,
      rel: 0,
      playsinline: 1,
      iv_load_policy: 3,
      origin: location.origin,
    },
    events: {
      onReady: onPlayerReady,
      onStateChange: onPlayerStateChange,
      onError: onPlayerError,
    },
  });

  els.playerFrame.classList.toggle('is-guest', !host);
  els.playerPlaceholder.classList.add('is-hidden');
  suppressSyncUntil = Date.now() + 1800;
}

function createSoundCloudPlayer(item) {
  if (!item?.embedUrl || !window.SC?.Widget) return;

  const host = isHost();
  mediaProvider = 'soundcloud';
  playerReady = false;
  scReady = false;
  scPlaying = false;
  scMuted = !pendingAudible;
  setSoundCloudPosition(0, true);
  scDuration = 0;
  currentSoundCloudKey = item.sourceId || item.sourceUrl;
  hasStarted = false;
  scPlaybackConfirmed = false;
  scUserPauseRequested = false;
  skipGuard = '';
  lastMuted = null;
  lastPlayState = null;
  pillMode = null;
  stuckSince = 0;

  const shouldPlay = Boolean(room.playback?.playing || (resumeAfterTakeover && isHost()));
  if (resumeAfterTakeover && host) resumeAfterTakeover = false;
  pendingAutoplay = shouldPlay;

  showAudioStage(item);
  els.playerFrame.classList.toggle('is-guest', !host);

  const iframe = document.createElement('iframe');
  iframe.title = 'SoundCloud player';
  iframe.allow = 'autoplay; encrypted-media';
  iframe.setAttribute('scrolling', 'no');
  iframe.setAttribute('frameborder', 'no');
  iframe.src = item.embedUrl;
  els.soundCloudHost.replaceChildren(iframe);

  const widget = window.SC.Widget(iframe);
  scWidget = widget;
  const events = window.SC.Widget.Events;
  const guard = () => mediaProvider === 'soundcloud' && scWidget === widget;

  widget.bind(events.READY, () => {
    if (!guard()) return;
    if (scLoadTimer) {
      clearTimeout(scLoadTimer);
      scLoadTimer = null;
    }
    onSoundCloudReady(widget, shouldPlay);
  });
  widget.bind(events.PLAY, () => {
    if (guard()) onSoundCloudPlay();
  });
  widget.bind(events.PAUSE, () => {
    if (guard()) onSoundCloudPause();
  });
  widget.bind(events.PLAY_PROGRESS, (event) => {
    if (guard()) onSoundCloudProgress(event);
  });
  widget.bind(events.SEEK, () => {
    if (guard()) onSoundCloudSeek(widget);
  });
  widget.bind(events.FINISH, () => {
    if (guard()) onSoundCloudFinish();
  });
  if (events.ERROR) {
    widget.bind(events.ERROR, () => {
      if (guard()) handlePlaybackError('That SoundCloud track could not be played.');
    });
  }

  if (scLoadTimer) clearTimeout(scLoadTimer);
  scLoadTimer = setTimeout(() => {
    if (mediaProvider === 'soundcloud' && !scReady) {
      handlePlaybackError('SoundCloud is taking too long to load.');
    }
  }, 15000);

  suppressSyncUntil = Date.now() + 1800;
  updatePlayerChrome();
  updateProgress();
}

function onSoundCloudReady(widget, initialAutoplay) {
  if (mediaProvider !== 'soundcloud' || scWidget !== widget) return;

  playerReady = true;
  scReady = true;
  pendingAutoplay = false;
  lastMuted = null;
  lastPlayState = null;

  try {
    widget.setVolume(scMuted ? 0 : volumePercent());
  } catch {
    // Ignore; volume can be applied later.
  }

  const start = Math.max(0, targetPosition());
  const wantsPlay = Boolean(room?.playback?.playing || initialAutoplay);
  suppressSyncUntil = Date.now() + 1200;

  setSoundCloudPosition(start, true);
  try {
    if (start > 1) widget.seekTo(Math.round(start * 1000));
    if (wantsPlay) widget.play();
    else widget.pause();
  } catch {
    // The play prompt remains available if the browser blocks autoplay.
  }

  widget.getDuration((value) => {
    if (mediaProvider !== 'soundcloud' || scWidget !== widget) return;
    const duration = Number(value);
    scDuration = Number.isFinite(duration) && duration > 0 ? duration / 1000 : 0;
    updateProgress();
  });

  els.playerPlaceholder.classList.add('is-hidden');
  updatePlayerChrome();
  updateProgress();
}

function onSoundCloudPlay() {
  if (mediaProvider !== 'soundcloud') return;
  scPlaying = true;
  scPositionAt = performance.now();
  hasStarted = true;
  scUserPauseRequested = false;
  if (isHost()) reportPlayback(true);
  updatePlayerChrome();
  updateProgress();
}

function onSoundCloudPause() {
  if (mediaProvider !== 'soundcloud') return;
  if (scPlaying) {
    scPosition = Math.max(0, scPosition + (performance.now() - scPositionAt) / 1000);
  }
  scPlaying = false;
  scPositionAt = performance.now();
  // SoundCloud can emit a pause while Chrome is refusing the first
  // autoplay. Only trust a pause after real progress (or a host action),
  // otherwise the room would silently pause for everyone.
  const intentional = scPlaybackConfirmed || scUserPauseRequested;
  scUserPauseRequested = false;
  if (isHost() && hasStarted && intentional) reportPlayback(false);
  updatePlayerChrome();
  updateProgress();
}

function onSoundCloudProgress(event) {
  if (!event || !Number.isFinite(event.currentPosition)) return;
  setSoundCloudPosition(event.currentPosition / 1000);
  if (scPosition >= 1.5) scPlaybackConfirmed = true;
}

function onSoundCloudSeek(widget) {
  try {
    widget.getPosition((value) => {
      if (mediaProvider !== 'soundcloud' || scWidget !== widget) return;
      const position = Number(value);
      if (Number.isFinite(position)) setSoundCloudPosition(position / 1000, true);
      updateProgress();
      if (isHost() && hasStarted) reportPlayback(scPlaying);
    });
  } catch {
    // Ignore.
  }
}

function onSoundCloudFinish() {
  if (mediaProvider !== 'soundcloud') return;
  scPlaying = false;
  updatePlayerChrome();
  updateProgress();
  if (isHost()) handleEnded();
}

function onPlayerReady() {
  if (!player || mediaProvider !== 'youtube') return;
  if (!room?.nowPlaying || room.nowPlaying.provider !== 'youtube') return;
  if (currentVideoId !== room.nowPlaying.sourceId) {
    playerReady = true;
    syncPlayer();
    return;
  }
  playerReady = true;
  hasStarted = false;

  try {
    player.mute();
    player.setVolume(volumePercent());
    if (pendingAudible) player.unMute();
  } catch {
    // Ignore — the player is still usable.
  }

  if (!room?.nowPlaying) return;
  const start = targetPosition();
  const shouldPlay = Boolean(room.playback?.playing || pendingAutoplay);
  pendingAutoplay = false;

  try {
    if (Math.abs((player.getCurrentTime() || 0) - start) > 2.5) {
      player.seekTo(start, true);
    }
    if (shouldPlay) player.playVideo();
    else player.pauseVideo();
  } catch {
    // Seek/play can fail before the video is ready; the verification below retries.
  }

  if (shouldPlay) {
    // Muted autoplay is widely allowed, but some browsers still refuse the
    // first call. Nudge it once, muted, so the host never silently stalls.
    setTimeout(() => {
      if (!player || !playerReady) return;
      if (room.nowPlaying?.sourceId !== currentVideoId) return;
      if (safePlayerState() === 1) return;
      try {
        player.mute();
        player.playVideo();
      } catch {
        return;
      }
      pendingAudible = false;
      updatePlayerChrome();
    }, 1200);
  }

  suppressSyncUntil = Date.now() + 1400;
  els.playerPlaceholder.classList.add('is-hidden');
  renderNow();
  updatePlayerChrome();
  updateProgress();
}

function onPlayerStateChange(event) {
  if (!isYouTubeMedia() || !playerReady || !room?.nowPlaying) return;

  if (isHost()) {
    if (event.data === 1) {
      hasStarted = true;
      reportPlayback(true);
    } else if (event.data === 2) {
      // Ignore the pause YouTube emits while it is refusing autoplay; the
      // host gets a "tap to play" prompt instead of silently pausing everyone.
      if (hasStarted) reportPlayback(false);
    } else if (event.data === 0) {
      handleEnded();
    }
  }

  updatePlayerChrome();
  updateProgress();
}

function onPlayerError(event) {
  if (!isYouTubeMedia() || !playerReady) return;
  const messages = {
    2: 'That video link is invalid.',
    5: 'This video cannot be played in an embedded player.',
    100: 'This video is private or has been removed.',
    101: 'The owner does not allow this video to be embedded.',
    150: 'The owner does not allow this video to be embedded.',
  };
  handlePlaybackError(messages[event.data] || 'This video could not be played.');
}

function handlePlaybackError(message) {
  const key = currentMediaKey();

  if (isHost()) {
    toast(`${message} Skipping to the next one…`, { error: true });
    if (skipGuard !== key) {
      skipGuard = key;
      setTimeout(() => {
        if (skipGuard === key) {
          socket.emit('playback:skip', {});
          skipGuard = '';
        }
      }, 1600);
    }
  } else {
    toast(message, { error: true });
  }
}

function handleEnded() {
  const key = currentMediaKey();
  if (!key || skipGuard === key) return;
  skipGuard = key;
  socket.timeout(8000).emit('playback:skip', {}, (error, response) => {
    if (error) skipGuard = '';
    else if (!response?.ok) {
      skipGuard = '';
      toast(response?.error || 'Could not advance the queue.', { error: true });
    }
  });
  setTimeout(() => {
    if (skipGuard === key) skipGuard = '';
  }, 4000);
}

function safePlayerState() {
  if (!player || !playerReady) return -1;
  try {
    return player.getPlayerState();
  } catch {
    return -1;
  }
}

function syncPlayer() {
  if (!room?.nowPlaying) return;
  const item = room.nowPlaying;

  if (item.provider === 'soundcloud') {
    if (mediaProvider !== 'soundcloud' || !scWidget) {
      rebuildPlayer();
      return;
    }
    if (!playerReady) return;
    const key = item.sourceId || item.sourceUrl;
    if (currentSoundCloudKey !== key) {
      rebuildPlayer();
      return;
    }
    applyRemotePlayback();
    return;
  }

  if (mediaProvider !== 'youtube' || !player) {
    rebuildPlayer();
    return;
  }
  if (!playerReady) return;

  if (currentVideoId !== item.sourceId) {
    currentVideoId = item.sourceId;
    skipGuard = '';
    hasStarted = false;
    lastPlayState = null;
    const start = Math.max(0, Math.floor(targetPosition()));
    const playing = Boolean(room.playback?.playing);
    try {
      if (playing) player.loadVideoById({ videoId: item.sourceId, startSeconds: start });
      else player.cueVideoById({ videoId: item.sourceId, startSeconds: start });
    } catch {
      return;
    }
    suppressSyncUntil = Date.now() + 1800;
    stuckSince = 0;
    applyMutePreference();
    els.playerPlaceholder.classList.add('is-hidden');
    updatePlayerChrome();
    return;
  }

  applyRemotePlayback();
}

function applyRemotePlayback() {
  if (!playerReady || !room?.nowPlaying) return;
  if (isHost()) return;
  if (Date.now() < suppressSyncUntil) return;

  const pb = room.playback;
  const target = targetPosition();

  if (isSoundCloudMedia()) {
    if (!scReady || !scWidget) return;
    try {
      if (pb?.playing) {
        if (!scPlaying) {
          if (Math.abs(scPosition - target) > 1.5) {
            setSoundCloudPosition(target, true);
            scWidget.seekTo(Math.round(target * 1000));
          }
          scWidget.play();
        } else if (Math.abs(scPosition - target) > 2.5) {
          setSoundCloudPosition(target, true);
          scWidget.seekTo(Math.round(target * 1000));
        }
      } else {
        if (scPlaying) scWidget.pause();
        if (Math.abs(scPosition - target) > 1.5) {
          setSoundCloudPosition(target, true);
          scWidget.seekTo(Math.round(target * 1000));
        }
      }
    } catch {
      return;
    }
    applyMutePreference();
    return;
  }

  if (!isYouTubeMedia()) return;

  const state = safePlayerState();
  if (state === -1) return;

  try {
    if (pb?.playing) {
      if (state === 1) {
        if (Math.abs(player.getCurrentTime() - target) > 2.5) player.seekTo(target, true);
      } else if (state === 2 || state === 5) {
        if (Math.abs(player.getCurrentTime() - target) > 1.5) player.seekTo(target, true);
        player.playVideo();
      }
    } else {
      if (state === 1) player.pauseVideo();
      if (Math.abs(player.getCurrentTime() - target) > 1.5) player.seekTo(target, true);
    }
  } catch {
    // The player may not be ready; periodic sync will try again.
    return;
  }

  applyMutePreference();
}

function applyMutePreference() {
  if (!playerReady) return;

  if (isSoundCloudMedia()) {
    if (!scReady || !scWidget) return;
    const muted = !pendingAudible;
    if (muted !== scMuted) {
      scMuted = muted;
      try {
        scWidget.setVolume(muted ? 0 : volumePercent());
      } catch {
        // Ignore.
      }
    }
    return;
  }

  if (isHost()) return;

  try {
    if (pendingAudible) {
      if (player.isMuted()) {
        player.unMute();
        player.setVolume(volumePercent());
      }
    } else if (!player.isMuted()) {
      player.mute();
    }
  } catch {
    // Ignore.
  }
}

function reportPlayback(playing) {
  if (!isHost() || !joined || !playerReady || !room?.nowPlaying) return;
  const position = mediaTime();
  if (!Number.isFinite(position)) return;
  socket.emit('playback:update', { playing: Boolean(playing), position });
}

function destroyPlayer() {
  if (scLoadTimer) {
    clearTimeout(scLoadTimer);
    scLoadTimer = null;
  }
  if (player) {
    try {
      player.destroy();
    } catch {
      // Ignore.
    }
  }

  player = null;
  scWidget = null;
  scReady = false;
  scPlaying = false;
  scMuted = true;
  setSoundCloudPosition(0, true);
  scDuration = 0;
  scPlaybackConfirmed = false;
  scUserPauseRequested = false;
  currentSoundCloudKey = null;
  mediaProvider = null;
  playerReady = false;
  currentVideoId = null;
  hasStarted = false;
  pendingAutoplay = false;
  skipGuard = '';
  lastMuted = null;
  lastPlayState = null;
  pillMode = null;
  stuckSince = 0;

  els.playerMount.replaceChildren();
  els.soundCloudHost.replaceChildren();
  hideAudioStage();
  els.playerMount.hidden = false;
  els.playerFrame.classList.remove('is-guest', 'is-audio');
  els.playBtn.hidden = true;
  setVolumeControlVisible(false);
  els.soundBtn.hidden = true;
  els.progressTrack.classList.remove('is-seekable');
  els.progressTrack.setAttribute('aria-hidden', 'true');
  els.progressTrack.removeAttribute('role');
  els.progressTrack.removeAttribute('tabindex');
  els.progressTrack.removeAttribute('title');
}

function clearPlayer() {
  destroyPlayer();
  els.playerPlaceholder.classList.remove('is-hidden');
  els.progressRow.hidden = true;
  els.nowEyebrow.classList.remove('is-live');
  els.timeCurrent.textContent = '0:00';
  els.timeTotal.textContent = '0:00';
  els.progressFill.style.width = '0%';
}

function rebuildPlayer() {
  if (playerReady) {
    try {
      pendingAudible = !mediaMuted();
    } catch {
      // Keep the previous preference.
    }
  }
  destroyPlayer();
  if (room?.nowPlaying) {
    ensurePlayer();
  } else {
    els.playerPlaceholder.classList.remove('is-hidden');
  }
}

/* ------------------------------------------------------------------ */
/* player chrome                                                       */
/* ------------------------------------------------------------------ */

function updatePlayerChrome() {
  if (!room?.nowPlaying || !playerReady) {
    setVolumeControlVisible(false);
    els.playBtn.hidden = true;
    els.soundBtn.hidden = true;
    return;
  }

  const muted = mediaMuted();
  pendingAudible = !muted;
  setVolumeControlVisible(true);
  updateVolumeControl();

  if (isHost()) {
    const playing = mediaPlaying();
    els.playBtn.hidden = false;
    if (playing !== lastPlayState) {
      lastPlayState = playing;
      els.playBtn.innerHTML = icon(playing ? 'pause' : 'play', 19);
      els.playBtn.title = playing ? 'Pause' : 'Play';
      els.playBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
      els.playBtn.classList.toggle('is-active', playing);
    }
  } else {
    els.playBtn.hidden = true;
    lastPlayState = null;
  }

  if (muted !== lastMuted) {
    lastMuted = muted;
    els.muteBtn.innerHTML = icon(muted ? 'mute' : 'volume', 19);
    els.muteBtn.title = muted ? 'Unmute' : 'Mute';
    els.muteBtn.setAttribute('aria-label', muted ? 'Unmute' : 'Mute');
  }

  let mode = null;
  const wantsPlay = Boolean(room.playback?.playing);

  if (wantsPlay && Date.now() > suppressSyncUntil) {
    let notPlaying;
    if (isSoundCloudMedia()) {
      notPlaying = !scPlaying;
    } else {
      const state = mediaState();
      notPlaying = state !== 1 && state !== 3 && state !== 0;
    }

    if (notPlaying) {
      if (!stuckSince) stuckSince = Date.now();
      if (Date.now() - stuckSince > 2500) mode = 'play';
    } else {
      stuckSince = 0;
    }
  } else {
    stuckSince = 0;
  }

  if (!mode && muted) mode = 'sound';

  if (mode !== pillMode) {
    pillMode = mode;
    if (!mode) {
      els.soundBtn.hidden = true;
    } else {
      els.soundBtn.innerHTML = `${icon(mode === 'sound' ? 'mute' : 'play', 17)}<span>${mode === 'sound' ? 'Tap for sound' : 'Tap to play'}</span>`;
      els.soundBtn.hidden = false;
    }
  }
}

function setProgressSeekable(seekable, current = 0, duration = 0) {
  if (seekable) {
    els.progressTrack.classList.add('is-seekable');
    if (els.progressTrack.getAttribute('role') !== 'slider') {
      els.progressTrack.setAttribute('role', 'slider');
      els.progressTrack.setAttribute('aria-label', 'Seek through the current track');
      els.progressTrack.removeAttribute('aria-hidden');
      els.progressTrack.title = 'Seek';
      els.progressTrack.tabIndex = 0;
    }
    els.progressTrack.setAttribute('aria-valuemin', '0');
    els.progressTrack.setAttribute('aria-valuemax', String(Math.max(1, Math.round(duration))));
    els.progressTrack.setAttribute('aria-valuenow', String(Math.max(0, Math.round(current))));
    return;
  }

  els.progressTrack.classList.remove('is-seekable');
  if (els.progressTrack.hasAttribute('role')) {
    els.progressTrack.removeAttribute('role');
    els.progressTrack.removeAttribute('tabindex');
    els.progressTrack.removeAttribute('title');
    els.progressTrack.removeAttribute('aria-label');
    els.progressTrack.removeAttribute('aria-valuemin');
    els.progressTrack.removeAttribute('aria-valuemax');
    els.progressTrack.removeAttribute('aria-valuenow');
    els.progressTrack.setAttribute('aria-hidden', 'true');
  }
}

function updateProgress() {
  if (!room?.nowPlaying) {
    els.progressRow.hidden = true;
    els.progressFill.style.width = '0%';
    setProgressSeekable(false);
    return;
  }

  els.progressRow.hidden = false;
  let current = playerReady ? mediaTime() : 0;
  const duration = playerReady ? mediaDuration() : 0;

  if (!duration) current = targetPosition();
  const percent = duration > 0 ? Math.min(100, Math.max(0, (current / duration) * 100)) : 0;

  els.timeCurrent.textContent = formatTime(current);
  els.timeTotal.textContent = duration > 0 ? formatTime(duration) : '–:––';
  els.progressFill.style.width = `${percent}%`;

  setProgressSeekable(isHost() && playerReady && duration > 0, current, duration);
}

/* ------------------------------------------------------------------ */
/* timers                                                              */
/* ------------------------------------------------------------------ */

setInterval(() => {
  updateProgress();
  updatePlayerChrome();
}, 500);

setInterval(() => {
  if (!joined || !room?.nowPlaying) return;
  if (isHost()) {
    if (!playerReady) return;
    if (mediaPlaying()) reportPlayback(true);
    else if (isSoundCloudMedia()) {
      if (hasStarted && scPlaybackConfirmed) reportPlayback(false);
    } else if (mediaState() === 2 && hasStarted) {
      reportPlayback(false);
    }
  } else {
    applyRemotePlayback();
  }
}, 3500);

let resizeTimer = 0;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (joined) renderPresence();
  }, 150);
});

window.addEventListener('beforeunload', () => {
  socket.disconnect();
});

window.KateboxMedia = {
  getState() {
    const item = room?.nowPlaying;
    if (!item) return { hasTrack: false, roomCode: room?.code || '' };

    const playing = Boolean(room.playback?.playing);
    let time = 0;
    let duration = 0;

    try {
      time = playing && playerReady && mediaPlaying() ? mediaTime() : targetPosition();
    } catch {
      time = targetPosition();
    }

    try {
      if (playerReady) duration = mediaDuration();
    } catch {
      duration = 0;
    }

    return {
      hasTrack: true,
      roomCode: room?.code || '',
      key: `${item.provider}:${item.sourceId}`,
      sourceId: item.sourceId || '',
      title: item.title || 'Untitled',
      author: item.author || '',
      provider: item.provider || 'youtube',
      playing,
      time: Number.isFinite(time) ? time : 0,
      duration: Number.isFinite(duration) ? duration : 0,
    };
  },
};

renderInviteQr();
boot();

