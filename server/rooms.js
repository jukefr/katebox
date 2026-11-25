import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export const MAX_QUEUE = 100;
export const ROOM_TTL_MS = 48 * 60 * 60 * 1000;

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const SOUNDCLOUD_API_RE = /^https:\/\/api\.soundcloud\.com\/(?:tracks|playlists)\/\d+$/;

export function normalizeCode(value) {
  return typeof value === 'string'
    ? value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8)
    : '';
}

export function makeCode(length = 6) {
  const bytes = randomBytes(length);
  let code = '';
  for (let i = 0; i < length; i += 1) {
    code += CODE_CHARS[bytes[i] % CODE_CHARS.length];
  }
  return code;
}

function roomNameFor(name) {
  return /s$/i.test(name) ? `${name}' room` : `${name}'s room`;
}

function playbackAt(position = 0, playing = false) {
  return { playing, position, at: Date.now() };
}

function shuffled(items) {
  const next = [...items];
  for (let i = next.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [next[i], next[j]] = [next[j], next[i]];
  }
  // Toggling shuffle on should visibly do something for a two-item queue.
  if (next.length > 1 && next.every((item, index) => item.id === items[index].id)) {
    [next[0], next[1]] = [next[1], next[0]];
  }
  return next;
}

function safeThumbnail(value) {
  if (typeof value !== 'string') return '';
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return '';
    const host = url.hostname.toLowerCase();
    if (host === 'i.ytimg.com' || host.endsWith('.ytimg.com') || host === 'sndcdn.com' || host.endsWith('.sndcdn.com')) {
      return url.href;
    }
  } catch {
    // Ignore malformed artwork URLs.
  }
  return '';
}

function validSoundCloudPage(value) {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'soundcloud.com') return false;
    const segments = url.pathname.split('/').filter(Boolean);
    if (segments.length < 2) return false;
    if (segments[1] === 'sets') return segments.length >= 3;
    return segments.length === 2;
  } catch {
    return false;
  }
}

function validSoundCloudEmbed(value) {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.hostname !== 'w.soundcloud.com' || url.pathname !== '/player/') return false;
    const apiUrl = url.searchParams.get('url') || '';
    return SOUNDCLOUD_API_RE.test(apiUrl);
  } catch {
    return false;
  }
}

function cleanItem(raw) {
  if (!raw || typeof raw !== 'object') return null;

  const provider = raw.provider === 'soundcloud' ? 'soundcloud' : 'youtube';
  let sourceId = typeof raw.sourceId === 'string' ? raw.sourceId.slice(0, 300) : '';
  let sourceUrl = typeof raw.sourceUrl === 'string' ? raw.sourceUrl.slice(0, 1000) : '';
  let embedUrl = typeof raw.embedUrl === 'string' ? raw.embedUrl.slice(0, 2048) : '';
  let thumbnail = safeThumbnail(raw.thumbnail);

  if (provider === 'youtube') {
    if (!sourceId && typeof raw.videoId === 'string') sourceId = raw.videoId;
    if (!VIDEO_ID_RE.test(sourceId)) return null;
    sourceUrl = `https://www.youtube.com/watch?v=${sourceId}`;
    embedUrl = '';
    if (!thumbnail) thumbnail = `https://i.ytimg.com/vi/${sourceId}/mqdefault.jpg`;
  } else {
    if (!SOUNDCLOUD_API_RE.test(sourceId) || sourceId.includes('/playlists/')) return null;
    if (!validSoundCloudPage(sourceUrl)) return null;
    if (!validSoundCloudEmbed(embedUrl)) return null;
  }

  return {
    id: typeof raw.id === 'string' ? raw.id : randomUUID(),
    provider,
    sourceId,
    sourceUrl,
    embedUrl,
    thumbnail,
    title: typeof raw.title === 'string' && raw.title.trim()
      ? raw.title.slice(0, 200)
      : provider === 'soundcloud' ? 'SoundCloud track' : 'YouTube video',
    author: typeof raw.author === 'string' ? raw.author.slice(0, 120) : '',
    addedBy: typeof raw.addedBy === 'string' ? raw.addedBy : 'unknown',
    addedByName: typeof raw.addedByName === 'string' ? raw.addedByName.slice(0, 24) : 'Someone',
    addedAt: Number.isFinite(raw.addedAt) ? raw.addedAt : Date.now(),
  };
}

function reviveRoom(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const code = normalizeCode(raw.code);
  if (!code) return null;
  const timestamp = Date.now();
  const queue = Array.isArray(raw.queue) ? raw.queue.map(cleanItem).filter(Boolean) : [];
  const nowPlaying = cleanItem(raw.nowPlaying);
  const playback = raw.playback && typeof raw.playback === 'object'
    ? {
        playing: Boolean(raw.playback.playing) && Boolean(nowPlaying),
        position: Number.isFinite(raw.playback.position) ? Math.max(0, raw.playback.position) : 0,
        at: Number.isFinite(raw.playback.at) ? raw.playback.at : timestamp,
      }
    : playbackAt();
  return {
    code,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.slice(0, 60) : 'Watch party',
    hostId: typeof raw.hostId === 'string' ? raw.hostId : '',
    hostName: typeof raw.hostName === 'string' ? raw.hostName.slice(0, 24) : 'Someone',
    createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : timestamp,
    updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : timestamp,
    nowPlaying,
    playback,
    queue,
    shuffle: Boolean(raw.shuffle),
    shuffleBackup: Array.isArray(raw.shuffleBackup)
      ? raw.shuffleBackup.filter((id) => typeof id === 'string')
      : [],
    resumeOnHostReconnect: false,
  };
}

export class RoomStore {
  constructor(file) {
    this.file = file;
    this.rooms = new Map();
    this.saveTimer = null;
    this.saving = null;
    this.lastPlaybackSave = new Map();
  }

  async load() {
    try {
      const raw = JSON.parse(await fs.readFile(this.file, 'utf8'));
      if (Array.isArray(raw?.rooms)) {
        for (const entry of raw.rooms) {
          const room = reviveRoom(entry);
          if (room) this.rooms.set(room.code, room);
        }
      }
    } catch (error) {
      if (error.code !== 'ENOENT') {
        console.warn(`[rooms] Could not read ${this.file}: ${error.message}`);
      }
    }
    this.prune();
  }

  get(code) {
    const normalized = normalizeCode(code);
    return normalized ? this.rooms.get(normalized) || null : null;
  }

  create({ hostId, hostName }) {
    let code = makeCode();
    while (this.rooms.has(code)) code = makeCode();
    const timestamp = Date.now();
    const room = {
      code,
      name: roomNameFor(hostName),
      hostId,
      hostName,
      createdAt: timestamp,
      updatedAt: timestamp,
      nowPlaying: null,
      playback: playbackAt(),
      queue: [],
      shuffle: false,
      shuffleBackup: [],
    };
    this.rooms.set(code, room);
    this.scheduleSave();
    return room;
  }

  touch(room) {
    room.updatedAt = Date.now();
    this.scheduleSave();
  }

  hasSource(room, provider, sourceId) {
    const match = (item) => item?.provider === provider && item.sourceId === sourceId;
    return match(room.nowPlaying) || room.queue.some(match);
  }

  addItem(room, {
    provider,
    sourceId,
    sourceUrl,
    embedUrl,
    thumbnail,
    title,
    author,
    addedBy,
    addedByName,
  }) {
    if (room.queue.length + (room.nowPlaying ? 1 : 0) >= MAX_QUEUE) {
      return { ok: false, error: 'The queue is full. Let a few play first.' };
    }
    if (this.hasSource(room, provider, sourceId)) {
      return { ok: false, error: "That's already in the queue." };
    }

    const item = {
      id: randomUUID(),
      provider,
      sourceId,
      sourceUrl,
      embedUrl,
      thumbnail,
      title,
      author,
      addedBy,
      addedByName,
      addedAt: Date.now(),
    };

    if (!room.nowPlaying) {
      room.nowPlaying = item;
      room.playback = playbackAt(0, true);
    } else if (room.shuffle && room.queue.length > 0) {
      const index = Math.floor(Math.random() * (room.queue.length + 1));
      room.queue.splice(index, 0, item);
      room.shuffleBackup.push(item.id);
    } else {
      room.queue.push(item);
      if (room.shuffle) room.shuffleBackup.push(item.id);
    }

    this.touch(room);
    return { ok: true, item };
  }

  reorderQueue(room, order) {
    if (!Array.isArray(order) || order.length !== room.queue.length) return false;
    if (order.some((id) => typeof id !== 'string')) return false;
    if (new Set(order).size !== order.length) return false;

    const byId = new Map(room.queue.map((item) => [item.id, item]));
    const next = order.map((id) => byId.get(id));
    if (next.some((item) => !item)) return false;

    room.queue = next;
    // A manual order is an explicit choice; leave shuffle mode rather than
    // restoring over it when the toggle is next switched off.
    if (room.shuffle) {
      room.shuffle = false;
      room.shuffleBackup = [];
    }
    this.touch(room);
    return true;
  }

  setShuffle(room, enabled) {
    const next = Boolean(enabled);
    if (next === Boolean(room.shuffle)) return true;

    if (next) {
      room.shuffleBackup = room.queue.map((item) => item.id);
      room.queue = shuffled(room.queue);
      room.shuffle = true;
    } else {
      const remaining = new Map(room.queue.map((item) => [item.id, item]));
      const restored = [];

      for (const id of room.shuffleBackup) {
        const item = remaining.get(id);
        if (!item) continue;
        restored.push(item);
        remaining.delete(id);
      }
      for (const item of room.queue) {
        if (!remaining.has(item.id)) continue;
        restored.push(item);
        remaining.delete(item.id);
      }

      room.queue = restored;
      room.shuffle = false;
      room.shuffleBackup = [];
    }

    this.touch(room);
    return true;
  }

  advance(room) {
    if (room.queue.length > 0) {
      room.nowPlaying = room.queue.shift();
      room.playback = playbackAt(0, true);
    } else {
      room.nowPlaying = null;
      room.playback = playbackAt();
    }
    this.touch(room);
    return room.nowPlaying;
  }

  removeItem(room, itemId) {
    const index = room.queue.findIndex((item) => item.id === itemId);
    if (index !== -1) {
      room.queue.splice(index, 1);
      this.touch(room);
      return { ok: true, removed: 'queued' };
    }
    if (room.nowPlaying?.id === itemId) {
      this.advance(room);
      return { ok: true, removed: 'current' };
    }
    return { ok: false };
  }

  playNow(room, itemId) {
    const index = room.queue.findIndex((item) => item.id === itemId);
    if (index === -1) return false;
    const [item] = room.queue.splice(index, 1);
    room.nowPlaying = item;
    room.playback = playbackAt(0, true);
    this.touch(room);
    return true;
  }

  setPlayback(room, { playing, position }) {
    const wasPlaying = room.playback.playing;
    room.resumeOnHostReconnect = false;
    if (!room.nowPlaying) {
      room.playback = playbackAt();
    } else {
      room.playback = {
        playing: Boolean(playing),
        position: Math.max(0, Math.min(position, 60 * 60 * 12)),
        at: Date.now(),
      };
    }
    room.updatedAt = Date.now();

    // Heartbeats arrive every few seconds. Persist the anchor on play/pause
    // changes and occasionally otherwise, rather than on every tick.
    const lastSaved = this.lastPlaybackSave.get(room.code) || 0;
    if (wasPlaying !== room.playback.playing || Date.now() - lastSaved > 30_000) {
      this.lastPlaybackSave.set(room.code, Date.now());
      this.scheduleSave();
    }
    return room.playback;
  }

  prune() {
    const cutoff = Date.now() - ROOM_TTL_MS;
    let removed = 0;
    for (const [code, room] of this.rooms) {
      if (room.updatedAt < cutoff) {
        this.rooms.delete(code);
        removed += 1;
      }
    }
    if (removed > 0) this.scheduleSave();
    return removed;
  }

  scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveNow().catch((error) => console.error(`[rooms] Save failed: ${error.message}`));
    }, 400);
    this.saveTimer.unref?.();
  }

  async saveNow() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (this.saving) await this.saving;

    const payload = JSON.stringify({ version: 1, rooms: [...this.rooms.values()] });
    const dir = path.dirname(this.file);
    const tmp = `${this.file}.tmp`;

    this.saving = (async () => {
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(tmp, payload);
      await fs.rename(tmp, this.file);
    })();

    try {
      await this.saving;
    } finally {
      this.saving = null;
    }
  }
}
