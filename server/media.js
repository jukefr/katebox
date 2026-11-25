import { fetchVideoMeta, parseVideoUrl } from './youtube.js';
import { fetchSoundCloudMeta, parseSoundCloudCandidate } from './soundcloud.js';

const YOUTUBE_HOST = 'https://www.youtube.com/watch?v=';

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
    // Ignore malformed thumbnail URLs.
  }
  return '';
}

function youtubeCandidate(videoId) {
  return {
    provider: 'youtube',
    sourceId: videoId,
    sourceUrl: `${YOUTUBE_HOST}${videoId}`,
    embedUrl: '',
    short: false,
  };
}

/**
 * Parse a YouTube video or SoundCloud track/playlist URL without doing
 * any network work. SoundCloud short links are resolved later.
 */
export function parseMediaUrl(input) {
  const videoId = parseVideoUrl(input);
  if (videoId) return youtubeCandidate(videoId);
  return parseSoundCloudCandidate(input);
}

/**
 * Fetch title/artwork/embed details for a parsed candidate.
 * Returns { ok, provider, sourceId, sourceUrl, embedUrl, title, author, thumbnail }
 * or { ok: false, error }.
 */
export async function fetchMediaMeta(candidate) {
  if (!candidate) return { ok: false, error: 'That link is not supported.' };

  if (candidate.provider === 'youtube') {
    const meta = await fetchVideoMeta(candidate.sourceId);
    if (!meta.ok) {
      return { ok: false, error: 'That video is private, removed, or unavailable.' };
    }
    return {
      ok: true,
      provider: 'youtube',
      sourceId: candidate.sourceId,
      sourceUrl: candidate.sourceUrl,
      embedUrl: '',
      title: meta.title,
      author: meta.author,
      thumbnail: safeThumbnail(`https://i.ytimg.com/vi/${candidate.sourceId}/mqdefault.jpg`),
    };
  }

  if (candidate.provider === 'soundcloud') {
    return fetchSoundCloudMeta(candidate);
  }

  return { ok: false, error: 'That link is not supported.' };
}
