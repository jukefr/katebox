const SHORT_HOSTS = new Set(['on.soundcloud.com', 'snd.sc']);
const PAGE_HOSTS = new Set(['soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com']);
const API_TRACK_RE = /^https:\/\/api\.soundcloud\.com\/(?:tracks|playlists)\/\d+$/;

const RESERVED_ROOTS = new Set([
  'about',
  'artists',
  'charts',
  'connect',
  'creators',
  'discover',
  'download',
  'imprint',
  'jobs',
  'login',
  'logout',
  'messages',
  'mobile',
  'notifications',
  'pages',
  'people',
  'pro',
  'search',
  'session',
  'settings',
  'signin',
  'stream',
  'tags',
  'terms-of-use',
  'upload',
  'you',
]);

function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function normalizeHost(hostname) {
  return hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
}

/**
 * Accept a canonical SoundCloud track or playlist page URL.
 * Returns null for profiles, search pages and anything that is not a track/set.
 */
export function parseSoundCloudPage(input) {
  if (typeof input !== 'string') return null;
  let value = input.trim();
  if (!value) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = `https://${value}`;

  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;

  const host = normalizeHost(url.hostname);
  if (!PAGE_HOSTS.has(host)) return null;

  const segments = url.pathname.split('/').filter(Boolean);
  if (segments.length < 2) return null;
  if (RESERVED_ROOTS.has(segments[0].toLowerCase())) return null;

  const isSet = segments[1].toLowerCase() === 'sets';
  if (isSet && segments.length < 3) return null;
  if (!isSet && segments.length !== 2) return null;

  return {
    provider: 'soundcloud',
    pageUrl: `https://soundcloud.com/${segments.join('/')}`,
    playlist: isSet,
    short: false,
  };
}

export function parseSoundCloudCandidate(input) {
  if (typeof input !== 'string') return null;
  let value = input.trim();
  if (!value) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = `https://${value}`;

  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;

  const host = url.hostname.toLowerCase();
  if (SHORT_HOSTS.has(host)) {
    return {
      provider: 'soundcloud',
      pageUrl: url.href,
      playlist: false,
      short: true,
    };
  }
  return parseSoundCloudPage(url.href);
}

async function followShortLink(shortUrl) {
  let current = shortUrl;
  for (let hop = 0; hop < 4; hop += 1) {
    const url = new URL(current);
    if (!SHORT_HOSTS.has(url.hostname.toLowerCase()) && !PAGE_HOSTS.has(url.hostname.toLowerCase())) {
      return null;
    }

    let response;
    try {
      response = await fetch(current, {
        redirect: 'manual',
        signal: AbortSignal.timeout(6000),
        headers: {
          accept: 'text/html,application/xhtml+xml',
          'user-agent': 'Mozilla/5.0 (compatible; Katebox/1.0; +https://github.com/)',
        },
      });
    } catch {
      return null;
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      response.body?.cancel();
      if (!location) return null;
      const next = new URL(location, current);
      if (!SHORT_HOSTS.has(next.hostname.toLowerCase()) && !PAGE_HOSTS.has(next.hostname.toLowerCase())) {
        return null;
      }
      current = next.href;
      continue;
    }

    response.body?.cancel();
    if (response.status !== 200) return null;
    return parseSoundCloudPage(current);
  }
  return null;
}

function safeArtwork(value) {
  if (typeof value !== 'string') return '';
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return '';
    const host = url.hostname.toLowerCase();
    if (host === 'sndcdn.com' || host.endsWith('.sndcdn.com')) return url.href;
  } catch {
    // Ignore malformed artwork URLs.
  }
  return '';
}

function extractEmbed(html) {
  if (typeof html !== 'string') return null;
  const match = html.match(/src=["']([^"']+)["']/i);
  if (!match) return null;

  let url;
  try {
    url = new URL(match[1].replace(/&amp;/g, '&'));
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.hostname !== 'w.soundcloud.com' || url.pathname !== '/player/') {
    return null;
  }

  const apiUrl = url.searchParams.get('url') || '';
  if (!API_TRACK_RE.test(apiUrl)) return null;

  url.searchParams.set('visual', 'false');
  url.searchParams.set('auto_play', 'false');
  url.searchParams.set('hide_related', 'true');
  url.searchParams.set('show_comments', 'false');
  url.searchParams.set('show_user', 'true');
  url.searchParams.set('show_reposts', 'false');
  url.searchParams.set('show_teaser', 'false');
  url.searchParams.set('color', '#f5a9b8');

  return { embedUrl: url.href, sourceId: apiUrl };
}

/**
 * Resolve a SoundCloud short link when needed, then fetch its public oEmbed
 * metadata and the canonical embed URL.
 */
export async function fetchSoundCloudMeta(candidate) {
  let page = candidate;

  if (candidate.short) {
    page = await followShortLink(candidate.pageUrl);
    if (!page) {
      return { ok: false, error: "That SoundCloud link couldn't be resolved." };
    }
  }

  if (page.playlist) {
    return { ok: false, error: "SoundCloud playlists aren't supported yet — paste an individual track link." };
  }

  const endpoint = `https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(page.pageUrl)}`;
  let response;
  try {
    response = await fetch(endpoint, {
      signal: AbortSignal.timeout(6000),
      headers: {
        accept: 'application/json',
        'user-agent': 'Mozilla/5.0 (compatible; Katebox/1.0; +https://github.com/)',
      },
    });
  } catch {
    return { ok: false, error: "Couldn't reach SoundCloud. Try again in a moment." };
  }

  if (response.status === 401 || response.status === 403 || response.status === 404) {
    return { ok: false, error: 'That SoundCloud track is private, removed, or not embeddable.' };
  }
  if (!response.ok) {
    return { ok: false, error: "Couldn't reach SoundCloud. Try again in a moment." };
  }

  let data;
  try {
    data = await response.json();
  } catch {
    return { ok: false, error: "Couldn't read that SoundCloud track." };
  }

  const embed = extractEmbed(data?.html);
  if (!embed) {
    return { ok: false, error: "That SoundCloud track can't be embedded." };
  }
  if (embed.sourceId.includes('/playlists/')) {
    return { ok: false, error: "SoundCloud playlists aren't supported yet — paste an individual track link." };
  }

  const author = cleanText(data?.author_name, 120);
  let title = cleanText(data?.title, 200) || 'SoundCloud track';
  const suffix = author ? ` by ${author}` : '';
  if (suffix && title.toLowerCase().endsWith(suffix.toLowerCase())) {
    title = title.slice(0, -suffix.length).trim() || title;
  }

  return {
    ok: true,
    provider: 'soundcloud',
    sourceId: embed.sourceId,
    sourceUrl: page.pageUrl,
    embedUrl: embed.embedUrl,
    title,
    author,
    thumbnail: safeArtwork(data?.thumbnail_url),
  };
}
