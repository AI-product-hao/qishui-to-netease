import { describe, expect, it } from 'vitest';
import {
  extractBalancedJson,
  extractEmbeddedPayload,
  extractPlaylistId,
  extractQishuiUrl,
  parseTracksFromPayload,
} from '../src/sources/qishui.js';
import { parseCsvTracks, parseJsonTracks, parseTextTracks } from '../src/sources/text.js';

describe('qishui parser', () => {
  it('extracts share URL from noisy Chinese share text', () => {
    const raw = '分享我喜欢的歌单给你：https://qishui.douyin.com/s/iAbCdEfG/ 复制此链接打开汽水音乐！';
    expect(extractQishuiUrl(raw)).toBe('https://qishui.douyin.com/s/iAbCdEfG/');
  });

  it('extracts playlist_id from query or path', () => {
    expect(extractPlaylistId('https://music.douyin.com/qishui/share/playlist?playlist_id=731234567890')).toBe(
      '731234567890',
    );
    expect(extractPlaylistId('https://qishui.douyin.com/playlist/739999999999')).toBe('739999999999');
  });

  it('parses balanced JSON from _ROUTER_DATA even with nested braces in strings', () => {
    const html = `
      <html><script>
        window._ROUTER_DATA = {"loaderData":{"playlist_page":{"playlist":{"id":"1001","title":"我喜欢的音乐","count_tracks":2},"track_list":[{"id":"t1","name":"晴天 {原版}","artists":[{"name":"周杰伦"}],"duration":269000},{"entity":{"track":{"track_id":"t2","title":"稻香","author":"周杰伦","duration_ms":223000}}}]}}};
      </script></html>
    `;
    const json = extractBalancedJson(html, '_ROUTER_DATA');
    expect(json).not.toBeNull();

    const parsed = parseTracksFromPayload(json);
    expect(parsed.playlistName).toBe('我喜欢的音乐');
    expect(parsed.playlistId).toBe('1001');
    expect(parsed.totalCount).toBe(2);
    expect(parsed.tracks).toHaveLength(2);
    expect(parsed.tracks[0]).toMatchObject({
      sourceId: 'qishui:t1',
      title: '晴天 {原版}',
      artists: ['周杰伦'],
      durationMs: 269000,
    });
    expect(parsed.tracks[1]).toMatchObject({
      sourceId: 'qishui:t2',
      title: '稻香',
      artists: ['周杰伦'],
      durationMs: 223000,
    });
  });

  it('extracts URI-encoded RENDER_DATA fallback script', () => {
    const payload = {
      playlistInfo: { id: '2026', name: '深夜循环' },
      tracks: [{ id: '99', name: '夜曲', artists: [{ name: '周杰伦' }], duration: 226 }],
    };
    const html = `<script id="RENDER_DATA" type="application/json">${encodeURIComponent(JSON.stringify(payload))}</script>`;
    const extracted = extractEmbeddedPayload(html);
    const parsed = parseTracksFromPayload(extracted);
    expect(parsed.playlistName).toBe('深夜循环');
    expect(parsed.tracks[0]?.durationMs).toBe(226000);
  });
});

describe('text / csv / json fallback parsers', () => {
  it('parses plain text tracks and deduplicates', () => {
    const txt = `
      # My list
      1. 晴天 - 周杰伦
      2. 珊瑚海 - 周杰伦 / 梁心颐
      晴天 - 周杰伦
    `;
    const tracks = parseTextTracks(txt);
    expect(tracks).toHaveLength(2);
    expect(tracks[1]?.artists).toEqual(['周杰伦', '梁心颐']);
  });

  it('parses CSV with Chinese headers', () => {
    const csv = `歌名,歌手,专辑,时长\n七里香,周杰伦,七里香,299\n`;
    const tracks = parseCsvTracks(csv);
    expect(tracks).toHaveLength(1);
    expect(tracks[0]).toMatchObject({
      title: '七里香',
      artists: ['周杰伦'],
      album: '七里香',
      durationMs: 299000,
    });
  });

  it('parses JSON array tracks', () => {
    const json = JSON.stringify([{ title: '花海', artists: ['周杰伦'], durationMs: 264000 }]);
    const tracks = parseJsonTracks(json);
    expect(tracks).toHaveLength(1);
    expect(tracks[0]?.title).toBe('花海');
  });
});
