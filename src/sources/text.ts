import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, extname } from 'node:path';
import type { SourcePlaylist, SourceTrack } from '../types.js';

function makeDeterministicId(prefix: string, title: string, artists: string[]): string {
  const hash = createHash('sha1')
    .update(`${title.toLowerCase()}|${artists.map((a) => a.toLowerCase()).join(',')}`)
    .digest('hex')
    .slice(0, 12);
  return `${prefix}:${hash}`;
}

function splitArtists(raw: string): string[] {
  return raw
    .split(/[/、,&]|feat\./i)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Parses plain text lines such as:
 *   "晴天 - 周杰伦"
 *   "1. 稻香 - 周杰伦"
 *   "晴天 — 周杰伦 / 某人"
 */
export function parseTextTracks(content: string): SourceTrack[] {
  const tracks: SourceTrack[] = [];
  const seen = new Set<string>();

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^\d+[.)、]\s*/, '');
    if (!line || line.startsWith('#')) continue;

    // Split by " - " / " — " / " – " / "\t"
    const parts = line.split(/\s+[-—–]\s+|\t+/);
    let title = '';
    let artists: string[] = [];

    if (parts.length >= 2) {
      title = (parts[0] ?? '').trim();
      artists = splitArtists(parts.slice(1).join(' - '));
    } else {
      // Fallback: single hyphen without spaces
      const fallback = line.split('-');
      if (fallback.length >= 2) {
        title = (fallback[0] ?? '').trim();
        artists = splitArtists(fallback.slice(1).join('-'));
      } else {
        title = line;
        artists = [];
      }
    }

    if (!title) continue;
    const sourceId = makeDeterministicId('text', title, artists);
    if (seen.has(sourceId)) continue;
    seen.add(sourceId);

    tracks.push({
      sourceId,
      title,
      artists,
      source: 'text',
    });
  }

  return tracks;
}

function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

export function parseCsvTracks(content: string): SourceTrack[] {
  const lines = content
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];

  const header = parseCsvLine(lines[0] ?? '').map((h) => h.toLowerCase());
  const hasHeader =
    header.some((h) => ['title', 'name', 'song', '歌名', '歌曲'].includes(h)) ||
    header.some((h) => ['artist', 'artists', 'singer', '歌手'].includes(h));

  const titleIdx = hasHeader
    ? Math.max(
        0,
        header.findIndex((h) => ['title', 'name', 'song', '歌名', '歌曲'].includes(h)),
      )
    : 0;
  const artistIdx = hasHeader
    ? header.findIndex((h) => ['artist', 'artists', 'singer', '歌手'].includes(h))
    : 1;
  const albumIdx = hasHeader
    ? header.findIndex((h) => ['album', '专辑'].includes(h))
    : -1;
  const durationIdx = hasHeader
    ? header.findIndex((h) => ['duration', 'durationms', 'duration_ms', '时长'].includes(h))
    : -1;

  const startRow = hasHeader ? 1 : 0;
  const tracks: SourceTrack[] = [];
  const seen = new Set<string>();

  for (let i = startRow; i < lines.length; i += 1) {
    const cols = parseCsvLine(lines[i] ?? '');
    const title = (cols[titleIdx] ?? '').trim();
    if (!title) continue;
    const artists = artistIdx >= 0 ? splitArtists(cols[artistIdx] ?? '') : [];
    const album = albumIdx >= 0 ? (cols[albumIdx] ?? '').trim() || undefined : undefined;
    const rawDur = durationIdx >= 0 ? Number(cols[durationIdx]) : Number.NaN;
    const durationMs =
      Number.isFinite(rawDur) && rawDur > 0
        ? rawDur < 10_000
          ? Math.round(rawDur * 1000)
          : Math.round(rawDur)
        : undefined;

    const sourceId = makeDeterministicId('csv', title, artists);
    if (seen.has(sourceId)) continue;
    seen.add(sourceId);

    tracks.push({
      sourceId,
      title,
      artists,
      album,
      durationMs,
      source: 'csv',
    });
  }

  return tracks;
}

export function parseJsonTracks(content: string): SourceTrack[] {
  const parsed = JSON.parse(content) as unknown;
  const items = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { tracks?: unknown }).tracks)
      ? ((parsed as { tracks: unknown[] }).tracks)
      : [];

  const tracks: SourceTrack[] = [];
  const seen = new Set<string>();

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const title = String(rec.title ?? rec.name ?? '').trim();
    if (!title) continue;

    const artists = Array.isArray(rec.artists)
      ? rec.artists.map((a) => String(a).trim()).filter(Boolean)
      : typeof rec.artist === 'string'
        ? splitArtists(rec.artist)
        : typeof rec.artists === 'string'
          ? splitArtists(rec.artists)
          : [];

    const sourceId =
      typeof rec.sourceId === 'string' && rec.sourceId.trim()
        ? rec.sourceId.trim()
        : makeDeterministicId('json', title, artists);

    if (seen.has(sourceId)) continue;
    seen.add(sourceId);

    const rawDur = Number(rec.durationMs ?? rec.duration_ms ?? rec.duration);
    const durationMs =
      Number.isFinite(rawDur) && rawDur > 0
        ? rawDur < 10_000
          ? Math.round(rawDur * 1000)
          : Math.round(rawDur)
        : undefined;

    tracks.push({
      sourceId,
      title,
      artists,
      album: typeof rec.album === 'string' ? rec.album.trim() || undefined : undefined,
      durationMs,
      source: 'json',
    });
  }

  return tracks;
}

export function loadLocalPlaylistFile(filePath: string): SourcePlaylist {
  const content = readFileSync(filePath, 'utf8');
  const ext = extname(filePath).toLowerCase();
  const name = basename(filePath, ext) || '本地导入歌单';

  if (ext === '.json') {
    const tracks = parseJsonTracks(content);
    return { id: `file:${name}`, name, source: 'json', tracks };
  }
  if (ext === '.csv') {
    const tracks = parseCsvTracks(content);
    return { id: `file:${name}`, name, source: 'csv', tracks };
  }

  const tracks = parseTextTracks(content);
  return { id: `file:${name}`, name, source: 'text', tracks };
}
