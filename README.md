# Katebox

A collaborative YouTube and SoundCloud queue for you and your friends. Start a room, share one link, and everyone adds videos or tracks. The host's player runs through the queue automatically — no accounts, no downloads, just a link.

![Katebox landing page](docs/landing.png)

## What it does

- **Rooms** — create a room in one click and get a short shareable code (`/r/ABC123`).
- **One shared queue** — anyone with the link can paste a YouTube URL or SoundCloud track. Titles and artwork are fetched from YouTube and SoundCloud oEmbed (no API key).
- **Drag to reorder** — drag the grip (or the artwork) to move anything up or down. The focused grip also responds to `↑` / `↓` for keyboard users. The new order is synced to everyone.
- **Shuffle mode** — toggle shuffle in the queue header. It randomises the upcoming queue and remembers the pre-shuffle order; switching it off restores that order. New items added while shuffled join the restored queue at the end. Dragging manually exits shuffle mode and keeps your order.
- **Scan to join** — a QR code near the top of the queue points at the room URL. Tap it for a large version that’s easy to scan from across the room.
- **Automatic playback** — the room creator is the host. Their player starts the first video or track and auto-advances when it ends. Guests stay in sync (play, pause, seek and drift correction).
- **Video and audio** — YouTube videos use the familiar video stage; SoundCloud tracks get an artwork stage with a custom transport, clean progress bar and a link back to the source.
- **Host controls** — play/pause, seek, skip, play now, and remove any item. Guests can remove items they added.
- **Presence** — see who is in the room. If the host disappears, playback pauses and anyone can take over.
- **Shared sound** — everyone controls their own audio. Browsers block autoplay with sound, so players start muted and show a one-tap prompt.
- **Persistence** — rooms survive server restarts and expire after 48 hours of inactivity.

![Katebox room with a video playing](docs/room.png)

![Katebox playing a SoundCloud track](docs/soundcloud.png)

## Run it

Requires Node.js 20 or newer.

```bash
npm install
npm start
```

Open <http://localhost:3000>.

For development, `npm run dev` restarts the server when server files change. The static frontend is plain HTML/CSS/JS and needs no build step.

### Environment

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `ROOMS_FILE` | `data/rooms.json` | Where rooms are persisted |

## How the sync works

- The server is the source of truth for the queue and an anchor for playback: `{ playing, position, at }`.
- The host reports playback changes and a heartbeat every few seconds. Guests calculate the expected position from the anchor and correct drift when it exceeds a couple of seconds.
- When a video or track ends for the host, the server advances the queue and every player loads the next item.
- If the host disconnects, the server freezes playback at that moment. The new host's **Take over** click resumes from the frozen position.
- Playback is driven by the host, but every browser plays its own copy of the media so remote friends can watch or listen together.
- SoundCloud playback runs through the official Widget API. The widget is kept out of the layout so the room can show its own artwork stage; the source link provides attribution.

## Host / guest rules

| Action | Host | Guest |
| --- | --- | --- |
| Add links | yes | yes |
| Reorder the queue | yes | yes |
| Toggle shuffle | yes | yes |
| Remove own items | yes | yes |
| Remove anyone's items | yes | no |
| Play a queued item now | yes | no |
| Skip current item | yes | no |
| Seek | yes | no |
| Take over when host is offline | — | yes |

The host role is tied to the browser's local identity. It transfers automatically after 30 seconds if the host is offline and other people are in the room, or immediately when someone taps **Take over**.

## Tech

- Node.js, Express 5, Socket.IO
- Vanilla HTML, CSS and JavaScript (ES modules)
- YouTube IFrame Player API and SoundCloud Widget API
- [SortableJS](https://github.com/SortableJS/Sortable) (vendored, MIT) for mouse and touch drag-and-drop
- [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) (vendored, MIT) for the invite QR
- Public oEmbed metadata from both providers (no API keys)
- Atomic JSON persistence (`data/rooms.json`), no database required

### Project layout

```
server/
  index.js       HTTP API, Socket.IO events, presence, host transfer
  rooms.js       Room state, queue logic, persistence
  media.js       Unified parsing/metadata for YouTube + SoundCloud
  youtube.js     YouTube URL parsing and oEmbed metadata
  soundcloud.js  SoundCloud URLs, short links, oEmbed and embed URLs
public/
  index.html     Landing page
  room.html      Room page
  css/styles.css
  js/            Frontend modules
  vendor/        Vendored SortableJS and qrcode-generator + licenses
scripts/
  smoke.mjs      Backend integration test
```

## Tests

With the server running:

```bash
npm run smoke
```

The smoke test creates a room, connects a host and a guest, adds YouTube and SoundCloud items, checks permissions and duplicates, reorders and shuffles the queue, skips tracks, verifies host disconnect handling, and promotes the guest to host.

## Notes and limitations

- Media must allow embedded playback; items that can't play are skipped automatically with a notice.
- **SoundCloud playlists/sets are not supported yet** — paste an individual track URL. Set links are rejected with a clear message.
- SoundCloud sometimes needs one tap before the browser lets the audio start. The room shows a **Tap to play / Tap for sound** prompt; after that, playback continues hands-free.
- YouTube's embedded player still shows some of its own chrome on mobile. Guests can't interact with the iframe itself (`controls=0` and pointer events are disabled).
- The host's tab must stay open to keep the party going. If it closes, playback pauses and anyone can take over.
- Users can add 15 links per minute per room. Rooms hold up to 100 items and expire after 48 hours of inactivity.
- No accounts or moderation beyond the host role — anyone with the link can join. Treat the link like a party invite.
- The QR code encodes the room page’s current origin. If you’re testing on `localhost`, phones can’t reach that address — use your machine’s network address or the public deployment URL.
- Put the app behind HTTPS in production so the clipboard API works everywhere. WebSocket support must be enabled in your reverse proxy.
- If you add your own Content-Security-Policy in a proxy, keep the app's provider allowances: `w.soundcloud.com` for the SoundCloud script/frame and `*.sndcdn.com` for artwork.
