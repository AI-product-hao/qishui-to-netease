import { describe, expect, it } from 'vitest';
import { matchTrack, normalizeText } from '../src/core/matcher.js';
import type { NeteaseSong, SourceTrack } from '../src/types.js';

function makeSong(partial: Partial<NeteaseSong> & { id: number; name: string }): NeteaseSong {
  return {
    artists: ['周杰伦'],
    album: '叶惠美',
    durationMs: 269000,
    fee: 1,
    noCopyright: false,
    aliases: [],
    ...partial,
  };
}

describe('smart matcher', () => {
  it('normalizes full-width characters and parenthetical tags', () => {
    expect(normalizeText('晴天（Live版）')).toBe('晴天');
    expect(normalizeText('Shape of You (feat. Ed)')).toBe('shape of you');
  });

  it('prefers original official track over DJ / Cover / Instrumental distractors', () => {
    const source: SourceTrack = {
      sourceId: 'qishui:1',
      title: '晴天',
      artists: ['周杰伦'],
      durationMs: 269000,
      source: 'qishui',
    };

    const candidates: NeteaseSong[] = [
      makeSong({ id: 101, name: '晴天 (DJ加速版)', artists: ['DJ小强'], durationMs: 185000 }),
      makeSong({ id: 102, name: '晴天 (伴奏)', artists: ['周杰伦'], durationMs: 269000 }),
      makeSong({ id: 103, name: '晴天 (女声翻唱)', artists: ['某翻唱歌手'], durationMs: 250000 }),
      makeSong({ id: 104, name: '晴天', artists: ['周杰伦'], durationMs: 269760 }),
    ];

    const res = matchTrack(source, candidates, 85);
    expect(res.confidence).toBe('high');
    expect(res.best?.song.id).toBe(104);
    expect(res.best?.score).toBe(100);
  });

  it('handles multi-artist order swaps cleanly', () => {
    const source: SourceTrack = {
      sourceId: 'qishui:2',
      title: '珊瑚海',
      artists: ['梁心颐', '周杰伦'],
      durationMs: 254000,
      source: 'qishui',
    };
    const candidates = [
      makeSong({ id: 201, name: '珊瑚海', artists: ['周杰伦', '梁心颐'], durationMs: 254500 }),
    ];
    const res = matchTrack(source, candidates, 85);
    expect(res.confidence).toBe('high');
    expect(res.best?.score).toBeGreaterThanOrEqual(95);
  });

  it('heavily penalizes no-copyright gray tracks', () => {
    const source: SourceTrack = {
      sourceId: 'qishui:3',
      title: '晴天',
      artists: ['周杰伦'],
      durationMs: 269000,
      source: 'qishui',
    };
    const candidates = [
      makeSong({ id: 301, name: '晴天', artists: ['周杰伦'], durationMs: 269000, noCopyright: true }),
    ];
    const res = matchTrack(source, candidates, 85);
    expect(res.confidence).not.toBe('high');
    expect(res.best?.score).toBeLessThan(85);
  });

  it('rejects wildly mismatched duration and artist', () => {
    const source: SourceTrack = {
      sourceId: 'qishui:4',
      title: '孤勇者',
      artists: ['陈奕迅'],
      durationMs: 256000,
      source: 'qishui',
    };
    const candidates = [
      makeSong({ id: 401, name: '孤勇者 0.8x 降调版', artists: ['网络热歌'], durationMs: 310000 }),
    ];
    const res = matchTrack(source, candidates, 85);
    expect(res.confidence).toBe('low');
  });
});
