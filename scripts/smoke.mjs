import assert from 'node:assert/strict';
import { io } from 'socket.io-client';

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const suffix = Math.random().toString(36).slice(2, 10);
const hostId = `host-${suffix}`;
const guestId = `guest-${suffix}`;

const videoA = 'https://www.youtube.com/watch?v=aqz-KE-bpKQ';
const videoB = 'https://youtu.be/dQw4w9WgXcQ';

function connect() {
  const socket = io(BASE, { transports: ['websocket'], forceNew: true });
  socket.latestState = null;
  socket.latestPlayback = null;
  socket.on('state', (state) => {
    socket.latestState = state;
  });
  socket.on('playback', (playback) => {
    socket.latestPlayback = playback;
  });
  return socket;
}

function emitAck(socket, event, payload) {
  return new Promise((resolve, reject) => {
    socket.timeout(20000).emit(event, payload, (error, response) => {
      if (error) reject(new Error(`${event} timed out`));
      else resolve(response);
    });
  });
}

function waitForState(socket, predicate, timeout = 8000) {
  if (socket.latestState && predicate(socket.latestState)) {
    return Promise.resolve(socket.latestState);
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off('state', handler);
      reject(new Error('Timed out waiting for room state'));
    }, timeout);
    const handler = (state) => {
      if (!predicate(state)) return;
      clearTimeout(timer);
      socket.off('state', handler);
      resolve(state);
    };
    socket.on('state', handler);
  });
}

function waitForPlayback(socket, predicate, timeout = 5000) {
  if (socket.latestPlayback && predicate(socket.latestPlayback)) {
    return Promise.resolve(socket.latestPlayback);
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off('playback', handler);
      reject(new Error('Timed out waiting for playback'));
    }, timeout);
    const handler = (playback) => {
      if (!predicate(playback)) return;
      clearTimeout(timer);
      socket.off('playback', handler);
      resolve(playback);
    };
    socket.on('playback', handler);
  });
}

const created = await fetch(`${BASE}/api/rooms`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ name: 'Host', userId: hostId }),
});
assert.equal(created.status, 201);
const { code } = await created.json();
console.log('room', code);

const host = connect();
const guest = connect();
await Promise.all([
  new Promise((resolve) => host.once('connect', resolve)),
  new Promise((resolve) => guest.once('connect', resolve)),
]);

const hostJoin = await emitAck(host, 'join', { code, userId: hostId, name: 'Host' });
assert.equal(hostJoin.ok, true);
assert.equal(hostJoin.state.hostId, hostId);
assert.equal(hostJoin.state.nowPlaying, null);
host.latestState = hostJoin.state;

const guestJoin = await emitAck(guest, 'join', { code, userId: guestId, name: 'Guest' });
assert.equal(guestJoin.ok, true);
assert.equal(guestJoin.state.participants.length, 2);
guest.latestState = guestJoin.state;

const startedPromise = waitForState(host, (state) => state.nowPlaying?.sourceId === 'aqz-KE-bpKQ');
const added = await emitAck(guest, 'queue:add', { url: videoA });
assert.equal(added.ok, true, added.error);
assert.equal(added.item.addedByName, 'Guest');

const started = await startedPromise;
assert.equal(started.playback.playing, true);
console.log('first video:', started.nowPlaying.title);

const second = await emitAck(guest, 'queue:add', { url: videoB });
assert.equal(second.ok, true, second.error);
assert.equal(second.item.sourceId, 'dQw4w9WgXcQ');
assert.equal(second.item.provider, 'youtube');

const duplicate = await emitAck(guest, 'queue:add', { url: videoA });
assert.equal(duplicate.ok, false);
console.log('duplicate rejected:', duplicate.error);

const guestSkip = await emitAck(guest, 'playback:skip', {});
assert.equal(guestSkip.ok, false);

const pausedPromise = waitForPlayback(guest, (playback) => playback.playing === false);
host.emit('playback:update', { playing: false, position: 42 });
const paused = await pausedPromise;
assert.ok(paused.position >= 42);

const advancedPromise = waitForState(guest, (state) => state.nowPlaying?.sourceId === 'dQw4w9WgXcQ');
const hostSkip = await emitAck(host, 'playback:skip', {});
assert.equal(hostSkip.ok, true);
assert.match(hostSkip.playing || '', /Never Gonna Give You Up/);
const advanced = await advancedPromise;
assert.equal(advanced.queue.length, 0);
assert.equal(advanced.nowPlaying.addedByName, 'Guest');
console.log('advanced to:', advanced.nowPlaying.title);

const emptyPromise = waitForState(host, (state) => state.nowPlaying === null);
const removed = await emitAck(guest, 'queue:remove', { itemId: advanced.nowPlaying.id });
assert.equal(removed.ok, true, 'the guest added it, so they may remove it');
const empty = await emptyPromise;
assert.equal(empty.playback.playing, false);

// SoundCloud track support
const scAdd = await emitAck(guest, 'queue:add', { url: 'https://soundcloud.com/forss/flickermood' });
assert.equal(scAdd.ok, true, scAdd.error);
assert.equal(scAdd.item.provider, 'soundcloud');
assert.match(scAdd.item.sourceId, /^https:\/\/api\.soundcloud\.com\/tracks\/\d+$/);
assert.match(scAdd.item.sourceUrl, /^https:\/\/soundcloud\.com\//);
assert.match(scAdd.item.thumbnail, /sndcdn\.com/);
const scState = await waitForState(host, (state) => state.nowPlaying?.provider === 'soundcloud');
assert.match(scState.nowPlaying.title, /Flickermood/);
assert.equal(scState.nowPlaying.author, 'Forss');
console.log('soundcloud track:', scState.nowPlaying.title);

const scDuplicate = await emitAck(guest, 'queue:add', { url: 'https://soundcloud.com/forss/flickermood?si=share-copy' });
assert.equal(scDuplicate.ok, false, 'the same SoundCloud track should not be queued twice');

const scSkip = await emitAck(host, 'playback:skip', {});
assert.equal(scSkip.ok, true);
await waitForState(host, (state) => state.nowPlaying === null);

const third = await emitAck(guest, 'queue:add', { url: videoA });
assert.equal(third.ok, true);
await waitForState(host, (state) => state.nowPlaying?.sourceId === 'aqz-KE-bpKQ');

host.emit('playback:update', { playing: true, position: 3 });
await waitForPlayback(guest, (playback) => playback.playing === true);

const frozenPromise = waitForPlayback(guest, (playback) => playback.playing === false);
host.disconnect();
const frozen = await frozenPromise;
assert.equal(frozen.playing, false);
console.log('host disconnect froze playback');

const promotedPromise = waitForState(guest, (state) => state.hostId === guestId);
const claim = await emitAck(guest, 'host:claim', {});
assert.equal(claim.ok, true, claim.error);
const promoted = await promotedPromise;
assert.equal(promoted.hostName, 'Guest');
console.log('host promoted to guest');

// Queue reordering and shuffle mode
const q1 = await emitAck(guest, 'queue:add', { url: videoB });
const q2 = await emitAck(guest, 'queue:add', { url: 'https://soundcloud.com/forss/flickermood' });
const q3 = await emitAck(guest, 'queue:add', { url: 'https://soundcloud.com/forss/soulhack' });
assert.equal(q1.ok && q2.ok && q3.ok, true);

const queued = await waitForState(guest, (state) => state.queue.length === 3);
const order = queued.queue.map((item) => item.id);
const reversed = [...order].reverse();
const reorder = await emitAck(guest, 'queue:reorder', { order: reversed });
assert.equal(reorder.ok, true, reorder.error);
await waitForState(guest, (state) => state.queue.every((item, index) => item.id === reversed[index]));
console.log('queue reordered');

const shuffleOn = await emitAck(guest, 'queue:shuffle', { enabled: true });
assert.equal(shuffleOn.ok, true);
const shuffled = await waitForState(guest, (state) => state.shuffle === true && state.queue.length === 3);
assert.notDeepEqual(shuffled.queue.map((item) => item.id), reversed);
const preShuffle = reversed;

const shuffleOff = await emitAck(guest, 'queue:shuffle', { enabled: false });
assert.equal(shuffleOff.ok, true);
const restored = await waitForState(guest, (state) => state.shuffle === false
  && state.queue.every((item, index) => item.id === preShuffle[index]));
console.log('shuffle restored the original order');

const shuffleAgain = await emitAck(guest, 'queue:shuffle', { enabled: true });
assert.equal(shuffleAgain.ok, true);
await waitForState(guest, (state) => state.shuffle === true);
const extra = await emitAck(guest, 'queue:add', { url: 'https://soundcloud.com/tycho/awake' });
assert.equal(extra.ok, true, extra.error);
await waitForState(guest, (state) => state.queue.length === 4);
const unshuffled = await emitAck(guest, 'queue:shuffle', { enabled: false });
assert.equal(unshuffled.ok, true);
const finalOrder = await waitForState(guest, (state) => state.queue.length === 4
  && state.queue[3]?.id === extra.item.id);
assert.deepEqual(finalOrder.queue.map((item) => item.id), [...preShuffle, extra.item.id]);
console.log('new item landed at the end when unshuffled');

host.close();
guest.close();
console.log('smoke test passed');
process.exit(0);
