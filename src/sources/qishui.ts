import { createHash } from 'node:crypto';
import type { SourcePlaylist, SourceTrack } from '../types.js';

const DEFAULT_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
};

const QISHUI_URL_REGEX =
  /https?:\/\/(?:[a-z0-9-]+\.)?(?:qishui\.douyin\.com|music\.douyin\.com|qishui\.com)\/[^\s"'<>]+/i;

/**
 * Extracts the first Qishui / Douyin Music URL from raw share text or a plain URL.
 */
export function extractQishuiUrl(input: string): string | null {
  const match = input.match(QISHUI_URL_REGEX);
  if (!match) return null;
  return match[0].replace(/[)\]}>,，。！？!；;]+$/u, '');
}

/**
 * Extracts playlist_id from a resolved Qishui URL.
 */
export function extractPlaylistId(urlStr: string): string | null {
  try {
    const url = new URL(urlStr);
    const fromQuery =
      url.searchParams.get('playlist_id') ??
      url.searchParams.get('id') ??
      url.searchParams.get('playlistId');
    if (fromQuery && /^\d+$/.test(fromQuery)) {
      return fromQuery;
    }
    const pathMatch = url.pathname.match(/playlist(?:\/detail)?\/(\d+)/i);
    if (pathMatch?.[1]) {
      return pathMatch[1];
    }
  } catch {
    // Fallback regex for malformed URLs
    const match = urlStr.match(/playlist_id=(\d+)/i);
    if (match?.[1]) return match[1];
  }
  return null;
}

/**
 * Extracts a balanced JSON object starting after a marker (e.g. `_ROUTER_DATA =`).
 * Much safer than greedy/lazy regex matching when HTML contains nested braces or strings.
 */
export function extractBalancedJson(html: string, marker: string): unknown | null {
  const idx = html.indexOf(marker);
  if (idx === -1) return null;

  const start = html.indexOf('{', idx + marker.length);
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < html.length; i += 1) {
    const ch = html[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        const candidate = html.slice(start, i + 1);
        try {
          return JSON.parse(candidate);
        } catch {
          return null;
        }
      }
    }
  }

  return null;
}

/**
 * Extracts embedded SSR payload from Qishui HTML page.
 */
export function extractEmbeddedPayload(html: string): unknown | null {
  const markers = ['_ROUTER_DATA', '__INITIAL_STATE__', '__NEXT_DATA__'];
  for (const marker of markers) {
    const parsed = extractBalancedJson(html, marker);
    if (parsed) return parsed;
  }

  // Try <script id="RENDER_DATA" type="application/json">URI-encoded JSON</script>
  const renderDataMatch = html.match(
    /<script[^>]*id=["']RENDER_DATA["'][^>]*>([\s\S]*?)<\/script>/i,
  );
  if (renderDataMatch?.[1]) {
    try {
      return JSON.parse(decodeURIComponent(renderDataMatch[1].trim()));
    } catch {
      try {
        return JSON.parse(renderDataMatch[1].trim());
      } catch {
        // ignore
      }
    }
  }

  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function extractArtistsFromNode(node: Record<string, unknown>): string[] {
  const rawArtists =
    node.artists ?? node.artist_list ?? node.singers ?? node.authors ?? node.artist;

  if (Array.isArray(rawArtists)) {
    const names = rawArtists
      .map((item) => {
        if (typeof item === 'string') return item.trim();
        const rec = asRecord(item);
        if (!rec) return '';
        const name = rec.name ?? rec.artist_name ?? rec.nickname ?? rec.author_name;
        return typeof name === 'string' ? name.trim() : '';
      })
      .filter(Boolean);
    if (names.length > 0) return names;
  }

  if (typeof node.author === 'string' && node.author.trim()) {
    return node.author
      .split(/[/、,&]|feat\./i)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  if (typeof node.artist_name === 'string' && node.artist_name.trim()) {
    return node.artist_name
      .split(/[/、,&]/i)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  return [];
}

function normalizeDurationMs(raw: unknown): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return undefined;
  // Heuristic: values < 10_000 are likely seconds rather than milliseconds
  return raw < 10_000 ? Math.round(raw * 1000) : Math.round(raw);
}

function tryParseTrackNode(raw: unknown): SourceTrack | null {
  const outer = asRecord(raw);
  if (!outer) return null;

  // Some Qishui payloads wrap track inside `entity.track` or `track`
  const entity = asRecord(outer.entity);
  const node = asRecord(entity?.track) ?? asRecord(outer.track) ?? outer;

  const rawTitle = node.name ?? node.title ?? node.track_name ?? node.song_name;
  if (typeof rawTitle !== 'string' || !rawTitle.trim()) return null;

  const artists = extractArtistsFromNode(node);
  if (artists.length === 0) return null;

  const rawId = node.id ?? node.track_id ?? node.song_id ?? outer.id;
  const sourceId =
    typeof rawId === 'string' || typeof rawId === 'number'
      ? `qishui:${String(rawId)}`
      : `qishui:${createHash('sha1')
          .update(`${rawTitle.trim()}|${artists.join(',')}`)
          .digest('hex')
          .slice(0, 12)}`;

  const albumRec = asRecord(node.album);
  const albumName =
    typeof albumRec?.name === 'string'
      ? albumRec.name.trim()
      : typeof node.album_name === 'string'
        ? node.album_name.trim()
        : undefined;

  const durationMs = normalizeDurationMs(
    node.duration_ms ?? node.duration ?? node.durationMs ?? node.play_duration,
  );

  return {
    sourceId,
    title: rawTitle.trim(),
    artists,
    album: albumName || undefined,
    durationMs,
    source: 'qishui',
  };
}

/**
 * Recursively traverses a decoded SSR JSON tree to locate playlist metadata and tracks.
 */
export function parseTracksFromPayload(payload: unknown): {
  playlistName?: string;
  playlistId?: string;
  totalCount?: number;
  tracks: SourceTrack[];
} {
  let playlistName: string | undefined;
  let playlistId: string | undefined;
  let totalCount: number | undefined;
  const trackMap = new Map<string, SourceTrack>();
  const visited = new Set<unknown>();

  function walk(node: unknown, depth: number): void {
    if (depth > 14 || node === null || node === undefined || typeof node !== 'object') return;
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      for (const item of node) {
        const parsed = tryParseTrackNode(item);
        if (parsed && !trackMap.has(parsed.sourceId)) {
          trackMap.set(parsed.sourceId, parsed);
        }
        walk(item, depth + 1);
      }
      return;
    }

    const rec = node as Record<string, unknown>;

    // Capture playlist metadata if present
    const playlistObj =
      asRecord(rec.playlist) ?? asRecord(rec.playlistInfo) ?? asRecord(rec.playlist_info);
    if (playlistObj) {
      if (!playlistName && typeof playlistObj.title === 'string' && playlistObj.title.trim()) {
        playlistName = playlistObj.title.trim();
      } else if (!playlistName && typeof playlistObj.name === 'string' && playlistObj.name.trim()) {
        playlistName = playlistObj.name.trim();
      }
      if (!playlistId && (typeof playlistObj.id === 'string' || typeof playlistObj.id === 'number')) {
        playlistId = String(playlistObj.id);
      }
      const rawTotal = playlistObj.count_tracks ?? playlistObj.track_count ?? playlistObj.total;
      if (!totalCount && typeof rawTotal === 'number' && rawTotal > 0) {
        totalCount = rawTotal;
      }
    }

    // Prioritize known track list keys
    const listKeys = ['trackList', 'track_list', 'tracks', 'media_resources', 'songs'];
    for (const key of listKeys) {
      const listVal = rec[key];
      if (Array.isArray(listVal)) {
        for (const item of listVal) {
          const parsed = tryParseTrackNode(item);
          if (parsed && !trackMap.has(parsed.sourceId)) {
            trackMap.set(parsed.sourceId, parsed);
          }
        }
      }
    }

    for (const value of Object.values(rec)) {
      if (value && typeof value === 'object') {
        walk(value, depth + 1);
      }
    }
  }

  walk(payload, 0);
  return {
    playlistName,
    playlistId,
    totalCount,
    tracks: Array.from(trackMap.values()),
  };
}

/**
 * Fetches and parses a public Qishui Music playlist share URL.
 */
export async function fetchQishuiPlaylist(
  rawInput: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SourcePlaylist> {
  const url = extractQishuiUrl(rawInput);
  if (!url) {
    throw new Error(
      '未识别到有效的汽水音乐分享链接（例如 https://qishui.douyin.com/s/xxxxxx/）。',
    );
  }

  const response = await fetchImpl(url, {
    method: 'GET',
    redirect: 'follow',
    headers: DEFAULT_HEADERS,
  });

  if (!response.ok) {
    throw new Error(`拉取汽水音乐分享页失败（HTTP ${response.status}）：${response.url}`);
  }

  const resolvedUrl = response.url || url;
  const html = await response.text();
  const payload = extractEmbeddedPayload(html);

  if (!payload) {
    throw new Error(
      '未能从汽水音乐分享页解析出歌单数据。请确认：\n' +
        '1. 该歌单（或“我喜欢的音乐”）已设为「公开可见」；\n' +
        '2. 分享链接未失效且未触发人机验证；\n' +
        '3. 也可先用文本文件（每行“歌名 - 歌手”）作为兜底输入运行同步。',
    );
  }

  const parsed = parseTracksFromPayload(payload);
  const playlistId = parsed.playlistId ?? extractPlaylistId(resolvedUrl) ?? 'unknown';

  if (parsed.tracks.length === 0) {
    throw new Error(
      '已打开汽水音乐分享页，但未提取到歌曲列表。请确认歌单非空且已设为公开可见。',
    );
  }

  return {
    id: playlistId,
    name: parsed.playlistName ?? '汽水音乐歌单',
    source: 'qishui',
    url: resolvedUrl,
    totalCount: parsed.totalCount ?? parsed.tracks.length,
    tracks: parsed.tracks,
  };
}
