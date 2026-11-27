import type {
  MatchConfidence,
  MatchResult,
  NeteaseSong,
  ScoredCandidate,
  SourceTrack,
} from '../types.js';

const VERSION_TAGS: Array<{ tag: string; pattern: RegExp; penaltyIfUnexpected: number }> = [
  { tag: 'instrumental', pattern: /(伴奏|纯音乐|instrumental|karaoke|off\s*vocal|消音)/i, penaltyIfUnexpected: 35 },
  { tag: 'dj', pattern: /(\bdj\b|dj版|电音版|慢摇|蹦迪|串烧|sped\s*up|加速版|0\.8x|降调)/i, penaltyIfUnexpected: 32 },
  { tag: 'cover', pattern: /(翻唱|cover|女声版|男声版|烟嗓版|吉他弹唱版|钢琴版)/i, penaltyIfUnexpected: 28 },
  { tag: 'remix', pattern: /(remix|混音|mashup)/i, penaltyIfUnexpected: 20 },
  { tag: 'live', pattern: /(\blive\b|现场版|演唱会)/i, penaltyIfUnexpected: 14 },
];

/**
 * Full-width to half-width & basic normalization for Chinese/English titles and artist names.
 */
export function normalizeText(input: string): string {
  return input
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[（(][^）)]*(?:feat\.?|ft\.?|live|dj|remix|伴奏|纯音乐|翻唱|cover|ver\.?|版|prod\.?)[^）)]*[）)]/gi, ' ')
    .replace(/[【\[][^】\]]*[】\]]/g, ' ')
    .replace(/\b(?:feat\.?|ft\.?)\s+.*$/i, ' ')
    .replace(/['"`~!@#$%^&*+=|\\:;,.<>?/\-—–_，。！？、；：“”‘’（）()\[\]【】《》]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractVersionTags(input: string): Set<string> {
  const tags = new Set<string>();
  for (const { tag, pattern } of VERSION_TAGS) {
    if (pattern.test(input)) {
      tags.add(tag);
    }
  }
  return tags;
}

/**
 * Normalized Levenshtein similarity in [0, 1].
 */
export function stringSimilarity(a: string, b: string): number {
  if (!a && !b) return 1;
  if (!a || !b) return 0;
  if (a === b) return 1;

  const lenA = a.length;
  const lenB = b.length;
  const prev = new Array<number>(lenB + 1);
  const curr = new Array<number>(lenB + 1);

  for (let j = 0; j <= lenB; j += 1) prev[j] = j;

  for (let i = 1; i <= lenA; i += 1) {
    curr[0] = i;
    const chA = a.charCodeAt(i - 1);
    for (let j = 1; j <= lenB; j += 1) {
      const cost = chA === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(
        (prev[j] ?? 0) + 1,
        (curr[j - 1] ?? 0) + 1,
        (prev[j - 1] ?? 0) + cost,
      );
    }
    for (let j = 0; j <= lenB; j += 1) {
      prev[j] = curr[j] ?? 0;
    }
  }

  const dist = prev[lenB] ?? Math.max(lenA, lenB);
  return Math.max(0, 1 - dist / Math.max(lenA, lenB));
}

function scoreTitle(sourceTitle: string, candidate: NeteaseSong): { score: number; reason: string } {
  const normSource = normalizeText(sourceTitle);
  const candidateTitles = [candidate.name, ...candidate.aliases].map(normalizeText).filter(Boolean);

  if (!normSource || candidateTitles.length === 0) {
    return { score: 0, reason: '歌名缺失' };
  }

  let bestSim = 0;
  let exact = false;
  let contains = false;

  for (const cand of candidateTitles) {
    if (cand === normSource) {
      exact = true;
      bestSim = 1;
      break;
    }
    if (cand.includes(normSource) || normSource.includes(cand)) {
      contains = true;
      const ratio = Math.min(cand.length, normSource.length) / Math.max(cand.length, normSource.length);
      bestSim = Math.max(bestSim, 0.78 + ratio * 0.2);
    }
    bestSim = Math.max(bestSim, stringSimilarity(normSource, cand));
  }

  const score = Math.round(bestSim * 45);
  if (exact) return { score: 45, reason: '歌名精确匹配' };
  if (contains) return { score, reason: `歌名高度包含 (${Math.round(bestSim * 100)}%)` };
  return { score, reason: `歌名相似度 ${Math.round(bestSim * 100)}%` };
}

function scoreArtists(sourceArtists: string[], candidateArtists: string[]): { score: number; reason: string } {
  const srcNorm = sourceArtists.map(normalizeText).filter(Boolean);
  const candNorm = candidateArtists.map(normalizeText).filter(Boolean);

  if (srcNorm.length === 0) {
    // Source has no artist info; give neutral partial credit so title+duration can still work
    return { score: 20, reason: '源曲目无歌手信息（按中性处理）' };
  }
  if (candNorm.length === 0) {
    return { score: 0, reason: '候选曲目无歌手信息' };
  }

  let matchedCount = 0;
  let bestPairSim = 0;

  for (const s of srcNorm) {
    let localBest = 0;
    for (const c of candNorm) {
      if (s === c) {
        localBest = 1;
        break;
      }
      if (s.includes(c) || c.includes(s)) {
        localBest = Math.max(localBest, 0.88);
      } else {
        localBest = Math.max(localBest, stringSimilarity(s, c));
      }
    }
    bestPairSim = Math.max(bestPairSim, localBest);
    if (localBest >= 0.8) {
      matchedCount += 1;
    }
  }

  const coverage = matchedCount / srcNorm.length;
  const combined = Math.max(coverage, bestPairSim * 0.85);
  const score = Math.round(Math.min(1, combined) * 35);

  if (coverage === 1) return { score: 35, reason: '歌手完全匹配' };
  if (matchedCount > 0) return { score, reason: `歌手部分匹配 (${matchedCount}/${srcNorm.length})` };
  return { score, reason: `歌手相似度 ${Math.round(bestPairSim * 100)}%` };
}

function scoreDuration(sourceDurationMs: number | undefined, candidateDurationMs: number): {
  score: number;
  penalty: number;
  reason: string;
} {
  if (!sourceDurationMs || sourceDurationMs <= 0 || !candidateDurationMs || candidateDurationMs <= 0) {
    // Neutral credit if duration metadata is unavailable
    return { score: 10, penalty: 0, reason: '无时长信息' };
  }

  const diffSec = Math.abs(sourceDurationMs - candidateDurationMs) / 1000;
  if (diffSec <= 3) return { score: 15, penalty: 0, reason: `时长一致 (差 ${diffSec.toFixed(1)}s)` };
  if (diffSec <= 8) return { score: 10, penalty: 0, reason: `时长接近 (差 ${diffSec.toFixed(1)}s)` };
  if (diffSec <= 15) return { score: 5, penalty: 0, reason: `时长略有差异 (差 ${diffSec.toFixed(1)}s)` };
  return { score: 0, penalty: 12, reason: `时长偏差较大 (差 ${diffSec.toFixed(1)}s)` };
}

/**
 * Scores a single NetEase candidate against a source track on a 0-100 scale.
 */
export function scoreCandidate(sourceTrack: SourceTrack, candidate: NeteaseSong): ScoredCandidate {
  const reasons: string[] = [];
  const titleRes = scoreTitle(sourceTrack.title, candidate);
  const artistRes = scoreArtists(sourceTrack.artists, candidate.artists);
  const durationRes = scoreDuration(sourceTrack.durationMs, candidate.durationMs);

  reasons.push(titleRes.reason, artistRes.reason);
  if (durationRes.reason !== '无时长信息') {
    reasons.push(durationRes.reason);
  }

  let bonus = 5; // Base copyright/version bonus
  let penalty = durationRes.penalty;

  // Version tag consistency check (prevents matching DJ/Cover/Instrumental when source is original)
  const sourceTags = extractVersionTags(sourceTrack.title);
  const candTags = extractVersionTags(`${candidate.name} ${candidate.aliases.join(' ')}`);

  for (const { tag, penaltyIfUnexpected } of VERSION_TAGS) {
    if (candTags.has(tag) && !sourceTags.has(tag)) {
      penalty += penaltyIfUnexpected;
      reasons.push(`疑似非原版(${tag})扣分`);
    } else if (sourceTags.has(tag) && !candTags.has(tag)) {
      penalty += 8;
      reasons.push(`缺少版本标记(${tag})`);
    }
  }

  if (candidate.noCopyright) {
    bonus = 0;
    penalty += 30;
    reasons.push('网易云无版权灰歌');
  }

  const rawScore = titleRes.score + artistRes.score + durationRes.score + bonus - penalty;
  const score = Math.max(0, Math.min(100, Math.round(rawScore)));

  return {
    song: candidate,
    score,
    reasons,
  };
}

/**
 * Ranks all candidates and determines confidence tier.
 */
export function matchTrack(
  sourceTrack: SourceTrack,
  candidates: NeteaseSong[],
  minHighScore = 85,
): MatchResult {
  const scored = candidates
    .map((c) => scoreCandidate(sourceTrack, c))
    .sort((a, b) => b.score - a.score);

  const best = scored[0] ?? null;
  let confidence: MatchConfidence = 'low';
  if (best) {
    if (best.score >= minHighScore) {
      confidence = 'high';
    } else if (best.score >= 60) {
      confidence = 'medium';
    }
  }

  return {
    sourceTrack,
    best,
    candidates: scored.slice(0, 5),
    confidence,
  };
}

/**
 * Builds an optimized NetEase search query from a source track.
 */
export function buildSearchQuery(track: SourceTrack): string {
  const primaryArtist = track.artists[0] ?? '';
  return primaryArtist ? `${track.title} ${primaryArtist}` : track.title;
}
