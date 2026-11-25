const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'youtu.be',
]);

/**
 * Pull a video id out of anything that looks like a YouTube link.
 * Supports watch?v=, youtu.be/, /shorts/, /embed/, /live/ and bare ids.
 */
export function parseVideoUrl(input) {
  if (typeof input !== 'string') return null;
  let value = input.trim();
  if (!value) return null;
  if (VIDEO_ID_RE.test(value)) return value;

  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = `https://${value}`;

  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;

  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (!YOUTUBE_HOSTS.has(host)) return null;

  if (host === 'youtu.be') {
    const id = url.pathname.split('/').filter(Boolean)[0];
    return id && VIDEO_ID_RE.test(id) ? id : null;
  }

  if (url.pathname === '/watch') {
    const id = url.searchParams.get('v');
    return id && VIDEO_ID_RE.test(id) ? id : null;
  }

  const match = url.pathname.match(/^\/(?:embed|shorts|live|v)\/([A-Za-z0-9_-]{11})(?:[/?]|$)/);
  return match ? match[1] : null;
}

function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/**
 * Fetch title and channel from YouTube's public oEmbed endpoint.
 * If the network is flaky we still accept the video, just without metadata.
 */
export async function fetchVideoMeta(videoId) {
  const page = `https://www.youtube.com/watch?v=${videoId}`;
  const endpoint = `https://www.youtube.com/oembed?url=${encodeURIComponent(page)}&format=json`;

  try {
    const response = await fetch(endpoint, {
      signal: AbortSignal.timeout(6000),
      headers: { accept: 'application/json' },
    });

    if (response.status === 401 || response.status === 404) {
      return { ok: false, reason: 'unavailable' };
    }
    if (!response.ok) {
      return { ok: true, title: 'YouTube video', author: '' };
    }

    const data = await response.json();
    const title = cleanText(data?.title, 200);
    const author = cleanText(data?.author_name, 120);
    return {
      ok: true,
      title: title || 'YouTube video',
      author,
    };
  } catch {
    return { ok: true, title: 'YouTube video', author: '' };
  }
}
