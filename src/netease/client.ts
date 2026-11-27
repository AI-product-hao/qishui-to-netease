import type { NeteaseSession, NeteaseSong } from '../types.js';
import { sleep, sleepWithJitter } from '../utils/config.js';
import { ncmApi } from './api.js';

export function formatApiError(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === 'object') {
    const rec = err as Record<string, unknown>;
    const body = rec.body as Record<string, unknown> | undefined;
    const code = body?.code ?? rec.status ?? rec.code;
    const msg = body?.message ?? body?.msg ?? rec.message ?? rec.msg;
    if (msg) return code ? `${String(msg)} (code=${String(code)})` : String(msg);
    try {
      return JSON.stringify(err);
    } catch {
      return String(err);
    }
  }
  return String(err);
}

function isRateLimitError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as Record<string, unknown>;
  const body = rec.body as Record<string, unknown> | undefined;
  const status = Number(rec.status ?? body?.code ?? 0);
  const msg = String(body?.message ?? body?.msg ?? rec.message ?? '');
  return status === 405 || status === 429 || /频繁|too many|rate/i.test(msg);
}

export interface NeteaseClientOptions {
  session?: NeteaseSession | null;
  delayMinMs?: number;
  delayMaxMs?: number;
}

export class NeteaseClient {
  private readonly cookie: string;
  private readonly userId: number;
  private readonly delayMinMs: number;
  private readonly delayMaxMs: number;

  constructor(options: NeteaseClientOptions = {}) {
    this.cookie = options.session?.cookie ?? '';
    this.userId = options.session?.userId ?? 0;
    this.delayMinMs = options.delayMinMs ?? 800;
    this.delayMaxMs = options.delayMaxMs ?? 1600;
  }

  private async pace(): Promise<void> {
    await sleepWithJitter(this.delayMinMs, this.delayMaxMs);
  }

  private async withRateLimitRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
    let attempt = 0;
    while (true) {
      try {
        return await fn();
      } catch (err) {
        if (attempt < maxRetries && isRateLimitError(err)) {
          attempt += 1;
          const backoffMs = 4000 * attempt;
          await sleep(backoffMs);
          continue;
        }
        throw new Error(formatApiError(err));
      }
    }
  }

  /**
   * Searches NetEase Cloud Music for single tracks.
   */
  async searchSongs(keywords: string, limit = 10): Promise<NeteaseSong[]> {
    return this.withRateLimitRetry(async () => {
      await this.pace();
      const res = await ncmApi.cloudsearch({
        keywords,
        type: 1,
        limit,
        offset: 0,
        ...(this.cookie ? { cookie: this.cookie } : {}),
      });

      const result = res.body?.result as Record<string, unknown> | undefined;
      const songs = (result?.songs ?? []) as Array<Record<string, unknown>>;

      return songs.map((raw) => {
        const arList = (raw.ar ?? raw.artists ?? []) as Array<Record<string, unknown>>;
        const alObj = (raw.al ?? raw.album ?? {}) as Record<string, unknown>;
        const privilege = (raw.privilege ?? {}) as Record<string, unknown>;
        const aliases = Array.isArray(raw.alia)
          ? raw.alia.map((a) => String(a))
          : Array.isArray(raw.alias)
            ? raw.alias.map((a) => String(a))
            : [];

        const st = typeof privilege.st === 'number' ? privilege.st : 0;
        const noCopyright = Boolean(raw.noCopyrightRcmd) || st < 0;

        return {
          id: Number(raw.id),
          name: String(raw.name ?? ''),
          artists: arList.map((a) => String(a.name ?? '')).filter(Boolean),
          album: String(alObj.name ?? ''),
          durationMs: Number(raw.dt ?? raw.duration ?? 0),
          fee: Number(raw.fee ?? 0),
          noCopyright,
          aliases,
        };
      });
    });
  }

  /**
   * Fetches all currently liked song IDs for the authenticated user.
   */
  async getLikedSongIds(): Promise<Set<number>> {
    this.requireAuth();
    const res = await ncmApi.likelist({
      uid: this.userId,
      cookie: this.cookie,
      timestamp: Date.now(),
    });
    const ids = (res.body?.ids ?? []) as unknown[];
    return new Set(ids.map((id) => Number(id)).filter((n) => Number.isFinite(n) && n > 0));
  }

  /**
   * Marks a song as liked ("我喜欢的音乐" / 红心).
   */
  async likeSong(songId: number): Promise<void> {
    this.requireAuth();
    await this.withRateLimitRetry(async () => {
      await this.pace();
      const res = await ncmApi.like({
        id: songId,
        like: true,
        cookie: this.cookie,
        timestamp: Date.now(),
      });
      const code = Number(res.body?.code ?? res.status);
      if (code !== 200) {
        throw { status: code, body: res.body };
      }
    });
  }

  /**
   * Finds an existing user-created playlist by name, or creates one if missing.
   */
  async ensurePlaylist(name: string): Promise<{ id: number; name: string; created: boolean }> {
    this.requireAuth();
    const res = await ncmApi.user_playlist({
      uid: this.userId,
      limit: 200,
      offset: 0,
      cookie: this.cookie,
    });

    const playlists = (res.body?.playlist ?? []) as Array<Record<string, unknown>>;
    const existing = playlists.find((p) => {
      const creator = p.creator as Record<string, unknown> | undefined;
      return String(p.name ?? '').trim() === name.trim() && Number(creator?.userId) === this.userId;
    });

    if (existing) {
      return { id: Number(existing.id), name: String(existing.name), created: false };
    }

    const createRes = await ncmApi.playlist_create({
      name: name.trim(),
      privacy: 10, // Private by default so synced songs don't clutter public profile
      type: 'NORMAL',
      cookie: this.cookie,
    });
    const createdId = Number(
      createRes.body?.id ?? (createRes.body?.playlist as Record<string, unknown> | undefined)?.id,
    );
    if (!createdId || Number.isNaN(createdId)) {
      throw new Error(`创建网易云歌单「${name}」失败：${JSON.stringify(createRes.body)}`);
    }

    return { id: createdId, name: name.trim(), created: true };
  }

  /**
   * Fetches existing song IDs inside a given playlist to avoid duplicate additions.
   */
  async getPlaylistTrackIds(playlistId: number): Promise<Set<number>> {
    this.requireAuth();
    const ids = new Set<number>();
    const pageSize = 500;
    let offset = 0;

    while (true) {
      const res = await ncmApi.playlist_track_all({
        id: playlistId,
        limit: pageSize,
        offset,
        cookie: this.cookie,
      });
      const songs = (res.body?.songs ?? []) as Array<Record<string, unknown>>;
      for (const s of songs) {
        const id = Number(s.id);
        if (Number.isFinite(id) && id > 0) ids.add(id);
      }
      if (songs.length < pageSize) break;
      offset += pageSize;
    }

    return ids;
  }

  /**
   * Adds one or more song IDs to a NetEase playlist.
   */
  async addTracksToPlaylist(playlistId: number, songIds: number[]): Promise<void> {
    this.requireAuth();
    if (songIds.length === 0) return;

    // Batch in chunks of 30 to avoid payload/rate limits
    const chunkSize = 30;
    for (let i = 0; i < songIds.length; i += chunkSize) {
      const chunk = songIds.slice(i, i + chunkSize);
      await this.pace();
      const res = await ncmApi.playlist_tracks({
        op: 'add',
        pid: playlistId,
        tracks: chunk.join(','),
        cookie: this.cookie,
        timestamp: Date.now(),
      });
      const body = (res.body?.body ?? res.body) as Record<string, unknown> | undefined;
      const code = Number(body?.code ?? res.body?.code ?? res.status);
      if (code !== 200 && code !== 502) {
        // 502 in playlist_tracks often means "track already exists in playlist"
        throw new Error(
          `写入歌单失败 (code=${code}): ${String(body?.message ?? res.body?.msg ?? '')}`,
        );
      }
    }
  }

  private requireAuth(): void {
    if (!this.cookie || !this.userId) {
      throw new Error('尚未登录网易云音乐。请先运行：qishui-to-netease login');
    }
  }
}
