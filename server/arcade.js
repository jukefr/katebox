/**
 * Socket.IO glue for Asteroid Beat controllers.
 *
 * The browser that opens the arcade is the authoritative game screen. It
 * creates a short session code, renders the chart, scores the notes and
 * receives direction events from phones. The server only relays those
 * events and broadcasts the host's state snapshots back to controllers.
 */

import { randomUUID } from 'node:crypto';
import { makeCode, normalizeCode } from './rooms.js';

const CONTROLLER_GRACE_MS = 60_000;
const INACTIVITY_MS = 30_000;

export function attachArcade(io, { cleanName, cleanUserId }) {
  /** @type {Map<string, {code:string, hostSocketId:string, createdAt:number, nextColor:number, controllers:Map<string, object>, lastState:object|null}>} */
  const sessions = new Map();

  const roomFor = (code) => `arcade:${code}`;

  function createCode() {
    let code = makeCode(6);
    while (sessions.has(code)) code = makeCode(6);
    return code;
  }

  function clearControllerTimer(entry) {
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
  }

  function kickController(session, entry) {
    if (!entry.connected) return;
    const socketId = entry.socketId;
    entry.connected = false;
    entry.socketId = null;
    clearControllerTimer(entry);
    if (socketId) io.to(socketId).emit('arcade:kicked', { reason: 'inactive' });
    io.to(session.hostSocketId).emit('arcade:controller', { id: entry.id, connected: false });
  }

  function touchController(session, entry) {
    clearControllerTimer(entry);
    entry.lastActivity = Date.now();
    entry.timer = setTimeout(() => {
      if (entry.connected) kickController(session, entry);
    }, INACTIVITY_MS);
    entry.timer.unref?.();
  }

  function closeSession(session, reason) {
    if (!session) return;
    io.to(roomFor(session.code)).emit('arcade:closed', { reason });
    for (const entry of session.controllers.values()) clearControllerTimer(entry);
    sessions.delete(session.code);
  }

  function respond(ack, value) {
    if (typeof ack === 'function') ack(value);
  }

  io.on('connection', (socket) => {
    socket.on('arcade:host', (payload, ack) => {
      const existingCode = socket.data.arcadeHostCode;
      const existing = existingCode ? sessions.get(existingCode) : null;
      if (existing && existing.hostSocketId === socket.id) {
        return respond(ack, { ok: true, code: existing.code });
      }

      const requested = normalizeCode(payload?.code);
      const code = requested && requested.length >= 4 ? requested : createCode();
      const session = {
        code,
        hostSocketId: socket.id,
        createdAt: Date.now(),
        nextColor: 0,
        controllers: new Map(),
        lastState: null,
      };
      if (sessions.has(session.code)) {
        session.code = createCode();
      }
      sessions.set(session.code, session);
      socket.data.arcadeHostCode = session.code;
      socket.join(roomFor(session.code));
      return respond(ack, { ok: true, code: session.code });
    });

    socket.on('arcade:close', () => {
      const code = socket.data.arcadeHostCode;
      const session = code ? sessions.get(code) : null;
      if (session && session.hostSocketId === socket.id) {
        closeSession(session, 'host-closed');
        socket.leave(roomFor(code));
        socket.data.arcadeHostCode = null;
      }
    });

    socket.on('arcade:join', (payload, ack) => {
      const code = normalizeCode(payload?.code);
      const session = sessions.get(code);
      if (!session) {
        return respond(ack, { ok: false, error: 'That game is no longer open.' });
      }

      let clientId = cleanUserId(payload?.clientId);
      if (!clientId) clientId = randomUUID();
      const name = cleanName(payload?.name) || 'Player';
      const mode = payload?.mode === 'tap' ? 'tap' : 'slide';

      let entry = session.controllers.get(clientId);
      const rejoin = Boolean(entry);
      if (entry) {
        clearControllerTimer(entry);
        entry.connected = true;
        entry.socketId = socket.id;
        entry.name = name;
        entry.mode = mode;
      } else {
        entry = {
          id: clientId,
          name,
          colorIndex: session.nextColor,
          socketId: socket.id,
          connected: true,
          mode,
          timer: null,
        };
        session.nextColor += 1;
        session.controllers.set(clientId, entry);
      }

      socket.data.arcadeCode = code;
      socket.data.arcadeClientId = clientId;
      socket.join(roomFor(code));
      touchController(session, entry);

      io.to(session.hostSocketId).emit('arcade:controller', {
        id: entry.id,
        name: entry.name,
        colorIndex: entry.colorIndex,
        mode: entry.mode,
        connected: true,
        rejoin,
      });

      return respond(ack, {
        ok: true,
        id: entry.id,
        name: entry.name,
        colorIndex: entry.colorIndex,
        mode: entry.mode,
        state: null,
        rejoin,
      });
    });

    socket.on('arcade:input', (payload) => {
      const code = socket.data.arcadeCode;
      const clientId = socket.data.arcadeClientId;
      const session = code ? sessions.get(code) : null;
      if (!session || !clientId) return;

      const direction = payload?.direction === -1 ? -1 : payload?.direction === 1 ? 1 : 0;
      if (!direction) return;

      const entry = session.controllers.get(clientId);
      if (!entry || !entry.connected) return;
      touchController(session, entry);

      // Generous token bucket: fast four-zone slides fit easily, runaway spam does not.
      const now = Date.now();
      const bucket = socket.data.arcadeBucket || { tokens: 24, at: now };
      bucket.tokens = Math.min(24, bucket.tokens + ((now - bucket.at) / 1000) * 60);
      bucket.at = now;
      if (bucket.tokens < 1) return;
      bucket.tokens -= 1;
      socket.data.arcadeBucket = bucket;

      const seq = Number.isFinite(payload?.seq) ? Math.max(0, Math.floor(payload.seq)) : 0;
      io.to(session.hostSocketId).emit('arcade:input', { id: clientId, direction, seq });
    });

    socket.on('arcade:start', () => {
      const code = socket.data.arcadeCode;
      const clientId = socket.data.arcadeClientId;
      const session = code ? sessions.get(code) : null;
      if (!session || !clientId) return;

      const entry = session.controllers.get(clientId);
      if (!entry || !entry.connected) return;
      touchController(session, entry);

      io.to(session.hostSocketId).emit('arcade:start', { id: clientId });
    });

    socket.on('arcade:pointer', (payload) => {
      const code = socket.data.arcadeCode;
      const clientId = socket.data.arcadeClientId;
      const session = code ? sessions.get(code) : null;
      if (!session || !clientId) return;
      const entry = session.controllers.get(clientId);
      if (!entry || !entry.connected) return;

      const zone = Number(payload?.zone);
      if (!Number.isInteger(zone) || zone < 0 || zone > 4) return;
      touchController(session, entry);
      io.to(session.hostSocketId).emit('arcade:pointer', {
        id: clientId,
        zone,
        down: Boolean(payload?.down),
      });
    });

    socket.on('arcade:tap', (payload) => {
      const code = socket.data.arcadeCode;
      const clientId = socket.data.arcadeClientId;
      const session = code ? sessions.get(code) : null;
      if (!session || !clientId) return;

      const zone = Number(payload?.zone);
      if (!Number.isInteger(zone) || zone < 0 || zone > 4) return;

      const entry = session.controllers.get(clientId);
      if (!entry || !entry.connected) return;
      touchController(session, entry);

      const now = Date.now();
      const bucket = socket.data.arcadeTapBucket || { tokens: 12, at: now };
      bucket.tokens = Math.min(12, bucket.tokens + ((now - bucket.at) / 1000) * 30);
      bucket.at = now;
      if (bucket.tokens < 1) return;
      bucket.tokens -= 1;
      socket.data.arcadeTapBucket = bucket;

      const seq = Number.isFinite(payload?.seq) ? Math.max(0, Math.floor(payload.seq)) : 0;
      io.to(session.hostSocketId).emit('arcade:tap', { id: clientId, zone, seq });
    });

    socket.on('arcade:state', (payload) => {
      const code = socket.data.arcadeHostCode;
      const session = code ? sessions.get(code) : null;
      if (!session || session.hostSocketId !== socket.id) return;
      if (!payload || typeof payload !== 'object') return;

      const players = Array.isArray(payload.players) ? payload.players : [];
      const byId = new Map();
      for (const player of players) {
        if (player && typeof player.id === 'string') byId.set(player.id, player);
      }

      for (const entry of session.controllers.values()) {
        if (!entry.connected || !entry.socketId) continue;
        io.to(entry.socketId).emit('arcade:state', {
          phase: payload.phase,
          title: payload.title,
          beatmapState: typeof payload.beatmapState === 'string' ? payload.beatmapState : '',
          sourcePlaying: Boolean(payload.sourcePlaying),
          sourceIdle: Boolean(payload.sourceIdle),
          wrap: Boolean(payload.wrap),
          player: byId.get(entry.id) || null,
        });
      }
    });

    socket.on('disconnect', () => {
      const hostCode = socket.data.arcadeHostCode;
      if (hostCode) {
        const session = sessions.get(hostCode);
        if (session && session.hostSocketId === socket.id) {
          closeSession(session, 'host-disconnected');
        }
      }

      const code = socket.data.arcadeCode;
      const clientId = socket.data.arcadeClientId;
      const session = code ? sessions.get(code) : null;
      if (!session || !clientId) return;

      const entry = session.controllers.get(clientId);
      if (!entry || entry.socketId !== socket.id) return;

      clearControllerTimer(entry);
      entry.connected = false;
      entry.socketId = null;
      io.to(session.hostSocketId).emit('arcade:controller', {
        id: entry.id,
        connected: false,
      });

      entry.timer = setTimeout(() => {
        if (!entry.connected && session.controllers.get(clientId) === entry) {
          session.controllers.delete(clientId);
        }
      }, CONTROLLER_GRACE_MS);
      entry.timer.unref?.();
    });
  });

  return { sessions };
}
