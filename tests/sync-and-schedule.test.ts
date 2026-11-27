import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runSync } from '../src/core/sync.js';
import { buildLaunchdPlist, parseTimeHHMM, parseWeekday } from '../src/schedule/launchd.js';
import type { NeteaseSong, SourcePlaylist } from '../src/types.js';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'q2n-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const SAMPLE_PLAYLIST: SourcePlaylist = {
  id: 'pl-1',
  name: '我喜欢的音乐',
  source: 'qishui',
  tracks: [
    { sourceId: 'qishui:1', title: '晴天', artists: ['周杰伦'], durationMs: 269000, source: 'qishui' },
    { sourceId: 'qishui:2', title: '夜曲', artists: ['周杰伦'], durationMs: 226000, source: 'qishui' },
  ],
};

function createMockClient() {
  const catalog: Record<string, NeteaseSong[]> = {
    '晴天 周杰伦': [
      { id: 1001, name: '晴天', artists: ['周杰伦'], album: '叶惠美', durationMs: 269000, fee: 1, noCopyright: false, aliases: [] },
    ],
    '夜曲 周杰伦': [
      { id: 1002, name: '夜曲', artists: ['周杰伦'], album: '十一月的萧邦', durationMs: 226000, fee: 1, noCopyright: false, aliases: [] },
    ],
  };

  return {
    searchSongs: vi.fn(async (query: string) => catalog[query] ?? []),
    getLikedSongIds: vi.fn(async () => new Set<number>([1002])),
    likeSong: vi.fn(async () => {}),
    ensurePlaylist: vi.fn(async (name: string) => ({ id: 9001, name, created: true })),
    getPlaylistTrackIds: vi.fn(async () => new Set<number>()),
    addTracksToPlaylist: vi.fn(async () => {}),
  };
}

describe('sync pipeline', () => {
  it('previews matches in dry-run without writing or mutating state', async () => {
    const configDir = createTempDir();
    const client = createMockClient();

    const summary = await runSync(
      {
        input: 'https://qishui.douyin.com/s/mock/',
        dryRun: true,
        like: false,
        playlistName: '汽水音乐同步',
        interactive: false,
        minScore: 85,
        force: false,
        delayMinMs: 0,
        delayMaxMs: 0,
        configDir,
      },
      {
        loadPlaylist: async () => SAMPLE_PLAYLIST,
        client,
        logger: () => {},
      },
    );

    expect(summary.wouldSync).toBe(2);
    expect(summary.synced).toBe(0);
    expect(client.addTracksToPlaylist).not.toHaveBeenCalled();
    expect(client.likeSong).not.toHaveBeenCalled();
  });

  it('syncs incrementally to liked songs and skips already synced tracks on second run', async () => {
    const configDir = createTempDir();
    const client = createMockClient();

    const baseOpts = {
      input: 'https://qishui.douyin.com/s/mock/',
      dryRun: false,
      like: true,
      playlistName: '汽水音乐同步',
      interactive: false,
      minScore: 85,
      force: false,
      delayMinMs: 0,
      delayMaxMs: 0,
      configDir,
    };

    const first = await runSync(baseOpts, {
      loadPlaylist: async () => SAMPLE_PLAYLIST,
      client,
      logger: () => {},
    });

    // 1002 is already in mocked getLikedSongIds, so only 1001 gets liked
    expect(first.synced).toBe(1);
    expect(first.alreadyOnNetease).toBe(1);
    expect(client.likeSong).toHaveBeenCalledTimes(1);
    expect(client.likeSong).toHaveBeenCalledWith(1001);

    // Second run should skip both tracks via local incremental state
    client.searchSongs.mockClear();
    const second = await runSync(baseOpts, {
      loadPlaylist: async () => SAMPLE_PLAYLIST,
      client,
      logger: () => {},
    });

    expect(second.skippedByState).toBe(2);
    expect(second.synced).toBe(0);
    expect(client.searchSongs).not.toHaveBeenCalled();
  });
});

describe('macOS launchd schedule generator', () => {
  it('validates HH:MM time strings and weekday values', () => {
    expect(parseTimeHHMM('21:30')).toEqual({ hour: 21, minute: 30 });
    expect(parseTimeHHMM('08:05')).toEqual({ hour: 8, minute: 5 });
    expect(() => parseTimeHHMM('25:00')).toThrow();
    expect(() => parseTimeHHMM('abc')).toThrow();

    expect(parseWeekday('sun')).toBe(0);
    expect(parseWeekday('周日')).toBe(0);
    expect(parseWeekday('7')).toBe(0);
    expect(parseWeekday('周一')).toBe(1);
    expect(() => parseWeekday('invalid')).toThrow();
  });

  it('generates valid launchd plist XML with escaped args and optional Weekday', () => {
    const plist = buildLaunchdPlist({
      input: 'https://qishui.douyin.com/s/abc/?a=1&b=2',
      hour: 10,
      minute: 0,
      weekday: 0,
      like: true,
      playlistName: '汽水音乐同步',
      minScore: 85,
      nodePath: '/opt/homebrew/bin/node',
      cliPath: '/path/to/qishui-to-netease/dist/cli.js',
      configDir: '/tmp/q2n-test-config',
    });

    expect(plist).toContain('<string>com.qishui-to-netease.sync</string>');
    expect(plist).toContain('<string>--only-new</string>');
    expect(plist).toContain('<key>Weekday</key>\n    <integer>0</integer>');
    expect(plist).toContain('<key>Hour</key>\n    <integer>10</integer>');
    expect(plist).toContain('https://qishui.douyin.com/s/abc/?a=1&amp;b=2');
    expect(plist).toContain('<string>--like</string>');
  });
});
