import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server } from 'socket.io';
import { MAX_QUEUE, RoomStore, normalizeCode } from './rooms.js';
import { fetchMediaMeta, parseMediaUrl } from './media.js';
import { beatmapErrorMessage, beatmapForItem } from './beatmaps.js';
import { attachArcade } from './arcade.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT) || 3000;
const ROOMS_FILE = process.env.ROOMS_FILE || path.join(ROOT, 'data', 'rooms.json');
const HOST_GRACE_MS = 30_000;

const store = new RoomStore(ROOMS_FILE);
await store.load();

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));

const CSP = [
  "default-src 'self'",
  "script-src 'self' https://www.youtube.com https://s.ytimg.com https://w.soundcloud.com",
  "frame-src https://www.youtube.com https://www.youtube-nocookie.com https://w.soundcloud.com",
  "img-src 'self' data: https://i.ytimg.com https://*.ytimg.com https://*.sndcdn.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "connect-src 'self' ws: wss: https://w.soundcloud.com https://api.soundcloud.com https://api-v2.soundcloud.com",
  "media-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

app.use((req, res, next) => {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

function cleanName(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 24);
}

function cleanUserId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(value) ? value : null;
}

app.get('/healthz', (req, res) => {
  res.json({ ok: true, rooms: store.rooms.size });
});

app.post('/api/rooms', (req, res) => {
  const name = cleanName(req.body?.name);
  const userId = cleanUserId(req.body?.userId);
  if (!name) return res.status(400).json({ error: 'Please tell us your name first.' });
  if (!userId) return res.status(400).json({ error: 'Something went wrong. Please reload the page.' });

  const room = store.create({ hostId: userId, hostName: name });
  return res.status(201).json({ code: room.code, name: room.name });
});

app.get('/api/rooms/:code', (req, res) => {
  const room = store.get(req.params.code);
  if (!room) return res.status(404).json({ exists: false });
  return res.json({
    exists: true,
    code: room.code,
    name: room.name,
    hostName: room.hostName,
    videos: room.queue.length + (room.nowPlaying ? 1 : 0),
  });
});

app.get('/api/beatmap', async (req, res) => {
  const code = normalizeCode(req.query.code);
  const room = store.get(code);
  if (!room) return res.status(404).json({ error: 'room-not-found' });

  const item = room.nowPlaying;
  if (!item) return res.status(404).json({ error: 'no-track' });

  const key = `${item.provider}:${item.sourceId}`;
  if (typeof req.query.key === 'string' && req.query.key && req.query.key !== key) {
    return res.status(409).json({ error: 'track-changed', key });
  }
  if (item.provider !== 'soundcloud') {
    return res.status(400).json({
      error: 'unsupported-provider',
      message: 'Mapped charts are currently SoundCloud-only',
    });
  }

  try {
    const chart = await beatmapForItem(item);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    return res.json(chart);
  } catch (error) {
    console.warn(`[beatmap] ${key}: ${error.message}`);
    return res.status(503).json({
      error: 'beatmap-unavailable',
      message: beatmapErrorMessage(error),
    });
  }
});

app.get('/r/:code', (req, res) => {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.sendFile(path.join(ROOT, 'public', 'room.html'));
});

app.get('/play/:code', (req, res) => {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.sendFile(path.join(ROOT, 'public', 'play.html'));
});

app.use(express.static(path.join(ROOT, 'public'), { maxAge: 0 }));

app.use((req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'Not found' });
  }
  return res.status(404).sendFile(path.join(ROOT, 'public', '404.html'));
});

const server = http.createServer(app);
const io = new Server(server, {
  pingInterval: 20_000,
  pingTimeout: 20_000,
  maxHttpBufferSize: 128 * 1024,
});

attachArcade(io, { cleanName, cleanUserId });

/** code -> Map<userId, { userId, name, sockets:Set, joinedAt }> */
const presence = new Map();
/** code -> timeout for promoting a new host */
const hostTimers = new Map();
/** `${code}:${userId}` -> array of add timestamps */
const addLog = new Map();

const channel = (code) => `room:${code}`;

function getPresence(code) {
  let map = presence.get(code);
  if (!map) {
    map = new Map();
    presence.set(code, map);
  }
  return map;
}

function isUserOnline(code, userId) {
  const entry = presence.get(code)?.get(userId);
  return Boolean(entry && entry.sockets.size > 0);
}

function publicParticipants(room) {
  const map = presence.get(room.code);
  if (!map) return [];
  return [...map.values()]
    .filter((entry) => entry.sockets.size > 0)
    .sort((a, b) => a.joinedAt - b.joinedAt)
    .map((entry) => ({
      id: entry.userId,
      name: entry.name,
      isHost: entry.userId === room.hostId,
    }));
}

function roomState(room) {
  return {
    code: room.code,
    name: room.name,
    hostId: room.hostId,
    hostName: room.hostName,
    createdAt: room.createdAt,
    nowPlaying: room.nowPlaying,
    playback: room.playback,
    queue: room.queue,
    shuffle: Boolean(room.shuffle),
    participants: publicParticipants(room),
    serverTime: Date.now(),
  };
}

function broadcastState(room) {
  io.to(channel(room.code)).emit('state', roomState(room));
}

function broadcastPlayback(room) {
  io.to(channel(room.code)).emit('playback', {
    ...room.playback,
    serverTime: Date.now(),
  });
}

function emitNotice(room, message) {
  io.to(channel(room.code)).emit('notice', { message });
}

function clearHostTimer(code) {
  const timer = hostTimers.get(code);
  if (timer) {
    clearTimeout(timer);
    hostTimers.delete(code);
  }
}

function freezePlayback(room) {
  if (!room.playback.playing) return;
  const elapsed = (Date.now() - room.playback.at) / 1000;
  room.playback = {
    playing: false,
    position: Math.max(0, room.playback.position + Math.max(0, elapsed)),
    at: Date.now(),
  };
  room.resumeOnHostReconnect = true;
  store.touch(room);
  broadcastPlayback(room);
}

function scheduleHostTransfer(code) {
  clearHostTimer(code);
  const timer = setTimeout(() => {
    hostTimers.delete(code);
    const room = store.get(code);
    if (!room || isUserOnline(code, room.hostId)) return;

    const candidates = [...getPresence(code).values()]
      .filter((entry) => entry.sockets.size > 0)
      .sort((a, b) => a.joinedAt - b.joinedAt);

    if (candidates.length === 0) return;

    const next = candidates[0];
    room.hostId = next.userId;
    room.hostName = next.name;
    room.resumeOnHostReconnect = false;
    store.touch(room);
    broadcastState(room);
    emitNotice(room, `${next.name} is now the host.`);
  }, HOST_GRACE_MS);
  timer.unref?.();
  hostTimers.set(code, timer);
}

function allowAdd(code, userId) {
  const key = `${code}:${userId}`;
  const now = Date.now();
  const recent = (addLog.get(key) || []).filter((stamp) => now - stamp < 60_000);
  if (recent.length >= 15) {
    addLog.set(key, recent);
    return false;
  }
  recent.push(now);
  addLog.set(key, recent);
  return true;
}

function socketContext(socket) {
  const { code, userId } = socket.data || {};
  if (!code || !userId) return null;
  const room = store.get(code);
  const entry = presence.get(code)?.get(userId);
  if (!room || !entry || !entry.sockets.has(socket.id)) return null;
  return {
    room,
    userId,
    name: entry.name,
    isHost: room.hostId === userId,
  };
}

function attachSocket(socket, room, { userId, name }) {
  const oldCode = socket.data?.code;
  if (oldCode && oldCode !== room.code) {
    detachSocket(socket);
  }

  socket.data = { code: room.code, userId };
  const map = getPresence(room.code);
  let entry = map.get(userId);
  if (entry) {
    entry.name = name;
    entry.sockets.add(socket.id);
  } else {
    entry = {
      userId,
      name,
      sockets: new Set([socket.id]),
      joinedAt: Date.now(),
    };
    map.set(userId, entry);
  }

  socket.join(channel(room.code));
  if (room.hostId === userId) {
    room.hostName = name;
    clearHostTimer(room.code);
    if (room.resumeOnHostReconnect) {
      room.resumeOnHostReconnect = false;
      if (room.nowPlaying) {
        store.setPlayback(room, { playing: true, position: room.playback.position });
        broadcastPlayback(room);
      }
    }
  } else if (!isUserOnline(room.code, room.hostId)) {
    scheduleHostTransfer(room.code);
  }
  store.touch(room);
}

function detachSocket(socket) {
  const { code, userId } = socket.data || {};
  socket.data = {};
  if (!code || !userId) return;

  const map = presence.get(code);
  const entry = map?.get(userId);
  if (entry) {
    entry.sockets.delete(socket.id);
    if (entry.sockets.size === 0) map.delete(userId);
  }
  if (map && map.size === 0) presence.delete(code);

  const room = store.get(code);
  if (!room) return;

  if (room.hostId === userId && !isUserOnline(code, userId)) {
    freezePlayback(room);
    scheduleHostTransfer(code);
  }
  broadcastState(room);
}

io.on('connection', (socket) => {
  socket.on('join', (payload, ack) => {
    const respond = typeof ack === 'function' ? ack : () => {};
    const code = normalizeCode(payload?.code);
    const name = cleanName(payload?.name);
    const userId = cleanUserId(payload?.userId);
    const room = store.get(code);
    if (!room) return respond({ ok: false, error: 'This room no longer exists.' });
    if (!name) return respond({ ok: false, error: 'Please choose a name first.' });
    if (!userId) return respond({ ok: false, error: 'Something went wrong. Please reload.' });

    attachSocket(socket, room, { userId, name });

    respond({ ok: true, state: roomState(room) });
    broadcastState(room);
    return undefined;
  });

  socket.on('user:rename', (payload, ack) => {
    const respond = typeof ack === 'function' ? ack : () => {};
    const ctx = socketContext(socket);
    const name = cleanName(payload?.name);
    if (!ctx) return respond({ ok: false, error: 'You are not in this room.' });
    if (!name) return respond({ ok: false, error: 'Please choose a name.' });

    const entry = presence.get(ctx.room.code)?.get(ctx.userId);
    if (entry) entry.name = name;
    if (ctx.room.hostId === ctx.userId) {
      ctx.room.hostName = name;
      store.touch(ctx.room);
    }
    broadcastState(ctx.room);
    return respond({ ok: true });
  });

  socket.on('arcade:launch', (payload, ack) => {
    const respond = typeof ack === 'function' ? ack : () => {};
    const ctx = socketContext(socket);
    if (!ctx) return respond({ ok: false, error: 'You are not in this room.' });
    if (!isUserOnline(ctx.room.code, ctx.room.hostId)) {
      return respond({ ok: false, error: 'The host is offline right now.' });
    }
    io.to(channel(ctx.room.code)).emit('arcade:launch', { byName: ctx.name });
    return respond({ ok: true });
  });

  socket.on('queue:add', async (payload, ack) => {
    const respond = typeof ack === 'function' ? ack : () => {};
    const ctx = socketContext(socket);
    if (!ctx) return respond({ ok: false, error: 'Reconnect and try again.' });

    const { room, userId, name } = ctx;
    const url = typeof payload?.url === 'string' ? payload.url.trim().slice(0, 2048) : '';
    const candidate = parseMediaUrl(url);
    if (!candidate) {
      return respond({ ok: false, error: 'Paste a YouTube or SoundCloud link.' });
    }
    if (room.queue.length + (room.nowPlaying ? 1 : 0) >= MAX_QUEUE) {
      return respond({ ok: false, error: 'The queue is full. Let a few play first.' });
    }
    if (!allowAdd(room.code, userId)) {
      return respond({ ok: false, error: 'Whoa, slow down a little. Try again in a minute.' });
    }

    try {
      const meta = await fetchMediaMeta(candidate);
      if (!meta.ok) {
        return respond({ ok: false, error: meta.error || 'That link is private, removed, or unavailable.' });
      }
      if (socket.data?.code !== room.code) {
        return respond({ ok: false, error: 'You left the room.' });
      }
      if (store.hasSource(room, meta.provider, meta.sourceId)) {
        return respond({ ok: false, error: "That's already in the queue." });
      }

      const wasEmpty = !room.nowPlaying;
      const result = store.addItem(room, {
        provider: meta.provider,
        sourceId: meta.sourceId,
        sourceUrl: meta.sourceUrl,
        embedUrl: meta.embedUrl,
        thumbnail: meta.thumbnail,
        title: meta.title,
        author: meta.author,
        addedBy: userId,
        addedByName: name,
      });
      if (!result.ok) return respond({ ok: false, error: result.error });

      if (wasEmpty && !isUserOnline(room.code, room.hostId)) {
        store.setPlayback(room, { playing: false, position: 0 });
      }

      broadcastState(room);
      return respond({ ok: true, item: result.item });
    } catch (error) {
      console.error('[queue:add]', error);
      return respond({ ok: false, error: 'Something went wrong while adding that link.' });
    }
  });

  socket.on('queue:remove', (payload, ack) => {
    const respond = typeof ack === 'function' ? ack : () => {};
    const ctx = socketContext(socket);
    if (!ctx) return respond({ ok: false });
    const itemId = typeof payload?.itemId === 'string' ? payload.itemId : '';
    const { room, userId, isHost } = ctx;
    const item = room.queue.find((entry) => entry.id === itemId)
      || (room.nowPlaying?.id === itemId ? room.nowPlaying : null);
    if (!item) return respond({ ok: false, error: 'That video is already gone.' });
    if (!isHost && item.addedBy !== userId) {
      return respond({ ok: false, error: 'Only the host can remove videos they did not add.' });
    }
    store.removeItem(room, itemId);
    broadcastState(room);
    return respond({ ok: true });
  });

  socket.on('queue:reorder', (payload, ack) => {
    const respond = typeof ack === 'function' ? ack : () => {};
    const ctx = socketContext(socket);
    if (!ctx) return respond({ ok: false });
    const order = Array.isArray(payload?.order) ? payload.order : null;
    if (!order) return respond({ ok: false, error: 'That queue order was invalid.' });
    if (!store.reorderQueue(ctx.room, order)) {
      return respond({ ok: false, error: 'The queue changed while you were dragging. Try again.' });
    }
    broadcastState(ctx.room);
    return respond({ ok: true, shuffle: Boolean(ctx.room.shuffle) });
  });

  socket.on('queue:shuffle', (payload, ack) => {
    const respond = typeof ack === 'function' ? ack : () => {};
    const ctx = socketContext(socket);
    if (!ctx) return respond({ ok: false });
    store.setShuffle(ctx.room, Boolean(payload?.enabled));
    broadcastState(ctx.room);
    return respond({ ok: true, shuffle: Boolean(ctx.room.shuffle) });
  });

  socket.on('queue:play', (payload, ack) => {
    const respond = typeof ack === 'function' ? ack : () => {};
    const ctx = socketContext(socket);
    if (!ctx) return respond({ ok: false });
    if (!ctx.isHost) return respond({ ok: false, error: 'Only the host can change what is playing.' });
    const itemId = typeof payload?.itemId === 'string' ? payload.itemId : '';
    if (!store.playNow(ctx.room, itemId)) {
      return respond({ ok: false, error: 'That video is no longer in the queue.' });
    }
    broadcastState(ctx.room);
    return respond({ ok: true });
  });

  socket.on('playback:update', (payload) => {
    const ctx = socketContext(socket);
    if (!ctx || !ctx.isHost) return;
    const position = Number(payload?.position);
    store.setPlayback(ctx.room, {
      playing: Boolean(payload?.playing),
      position: Number.isFinite(position) ? position : 0,
    });
    broadcastPlayback(ctx.room);
  });

  socket.on('playback:skip', (payload, ack) => {
    const respond = typeof ack === 'function' ? ack : () => {};
    const ctx = socketContext(socket);
    if (!ctx) return respond({ ok: false });
    if (!ctx.isHost) return respond({ ok: false, error: 'Only the host can skip.' });
    const next = store.advance(ctx.room);
    broadcastState(ctx.room);
    return respond({ ok: true, playing: next?.title || null });
  });

  socket.on('host:claim', (payload, ack) => {
    const respond = typeof ack === 'function' ? ack : () => {};
    const ctx = socketContext(socket);
    if (!ctx) return respond({ ok: false });
    if (ctx.room.hostId === ctx.userId) {
      return respond({ ok: true, alreadyHost: true });
    }
    if (isUserOnline(ctx.room.code, ctx.room.hostId)) {
      return respond({ ok: false, error: 'The host is still here.' });
    }

    clearHostTimer(ctx.room.code);
    ctx.room.hostId = ctx.userId;
    ctx.room.hostName = ctx.name;
    ctx.room.resumeOnHostReconnect = false;
    store.touch(ctx.room);
    broadcastState(ctx.room);
    emitNotice(ctx.room, `${ctx.name} took over as host.`);
    return respond({ ok: true });
  });

  socket.on('disconnect', () => {
    detachSocket(socket);
  });
});

const cleanup = setInterval(() => {
  const removed = store.prune();
  if (removed > 0) {
    for (const code of [...presence.keys()]) {
      if (!store.get(code)) {
        presence.delete(code);
        clearHostTimer(code);
      }
    }
  }
  const cutoff = Date.now() - 5 * 60_000;
  for (const [key, stamps] of addLog) {
    const recent = stamps.filter((stamp) => stamp > cutoff);
    if (recent.length === 0) addLog.delete(key);
    else addLog.set(key, recent);
  }
}, 30 * 60_000);
cleanup.unref?.();

server.listen(PORT, () => {
  console.log(`Katebox is listening on http://localhost:${PORT}`);
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n${signal} received, saving rooms…`);
  clearInterval(cleanup);
  try {
    await store.saveNow();
  } catch (error) {
    console.error(`Could not save rooms: ${error.message}`);
  }
  io.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
