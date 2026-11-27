import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { stdin as inputStream, stdout as outputStream } from 'node:process';
import pc from 'picocolors';
import type {
  MatchResult,
  NeteaseSong,
  SourcePlaylist,
  SourceTrack,
  SyncOptions,
  SyncSummary,
} from '../types.js';
import { loadSourcePlaylist } from '../sources/index.js';
import { loadSavedSession, verifySession } from '../netease/auth.js';
import { NeteaseClient } from '../netease/client.js';
import { buildSearchQuery, matchTrack } from './matcher.js';
import { SyncStateStore } from './state.js';

export interface SyncDependencies {
  loadPlaylist?: (input: string) => Promise<SourcePlaylist>;
  client?: Pick<
    NeteaseClient,
    | 'searchSongs'
    | 'getLikedSongIds'
    | 'likeSong'
    | 'ensurePlaylist'
    | 'getPlaylistTrackIds'
    | 'addTracksToPlaylist'
  >;
  promptSelect?: (result: MatchResult) => Promise<NeteaseSong | null>;
  logger?: (line: string) => void;
}

async function defaultPromptSelect(result: MatchResult): Promise<NeteaseSong | null> {
  if (!process.stdin.isTTY) return null;
  const rl = createInterface({ input: inputStream, output: outputStream });
  try {
    console.log(
      `\n${pc.yellow('?')} 中置信度匹配：${pc.bold(result.sourceTrack.title)} - ${result.sourceTrack.artists.join(' / ')}`,
    );
    result.candidates.forEach((c, idx) => {
      const dur = c.song.durationMs ? `${Math.round(c.song.durationMs / 1000)}s` : '?s';
      console.log(
        `  [${idx + 1}] (${c.score}分) ${c.song.name} - ${c.song.artists.join(' / ')} [${c.song.album || '未知专辑'} | ${dur}] (${c.reasons.join(', ')})`,
      );
    });
    const answer = (await rl.question('  输入编号收藏，直接回车跳过: ')).trim();
    const num = Number(answer);
    if (Number.isInteger(num) && num >= 1 && num <= result.candidates.length) {
      return result.candidates[num - 1]?.song ?? null;
    }
    return null;
  } finally {
    rl.close();
  }
}

export function formatSyncReportMarkdown(
  playlist: SourcePlaylist,
  summary: SyncSummary,
  options: SyncOptions,
): string {
  const lines: string[] = [
    `# 汽水音乐 → 网易云音乐 同步报告`,
    ``,
    `- **同步时间**：${new Date().toLocaleString('zh-CN', { hour12: false })}`,
    `- **来源歌单**：${playlist.name}（共 ${summary.totalSource} 首）`,
    `- **模式**：${options.dryRun ? 'Dry-Run 预览（未修改网易云账号）' : options.like ? '直接点亮「我喜欢的音乐（红心）」' : `同步至歌单「${options.playlistName}」`}`,
    `- **历史已同步跳过**：${summary.skippedByState} 首`,
    `- **网易云已存在跳过**：${summary.alreadyOnNetease} 首`,
    `- **本次成功收藏**：${options.dryRun ? `${summary.wouldSync} 首（预览）` : `${summary.synced} 首`}`,
    `- **待人工复核（60-84 分）**：${summary.needsReview.length} 首`,
    `- **未匹配 / 无版权（<60 分）**：${summary.unmatched.length} 首`,
    ``,
  ];

  if (summary.needsReview.length > 0) {
    lines.push(`## 待人工复核（中置信度）`, ``, `| 汽水曲目 | 最佳候选（网易云） | 分数 | 原因 |`, `| :--- | :--- | :---: | :--- |`);
    for (const item of summary.needsReview) {
      const src = `${item.sourceTrack.title} - ${item.sourceTrack.artists.join(' / ')}`;
      const cand = item.best
        ? `${item.best.song.name} - ${item.best.song.artists.join(' / ')} (ID: ${item.best.song.id})`
        : '无';
      lines.push(`| ${src} | ${cand} | ${item.best?.score ?? 0} | ${item.best?.reasons.join('; ') ?? ''} |`);
    }
    lines.push(``);
  }

  if (summary.unmatched.length > 0) {
    lines.push(`## 未找到或无版权曲目`, ``, `| 汽水曲目 | 最高候选分 | 说明 |`, `| :--- | :---: | :--- |`);
    for (const item of summary.unmatched) {
      const src = `${item.sourceTrack.title} - ${item.sourceTrack.artists.join(' / ')}`;
      const reason = item.best ? `${item.best.song.name} (${item.best.reasons.join('; ')})` : '搜索无结果';
      lines.push(`| ${src} | ${item.best?.score ?? 0} | ${reason} |`);
    }
    lines.push(``);
  }

  return lines.join('\n');
}

export async function runSync(
  options: SyncOptions,
  deps: SyncDependencies = {},
): Promise<SyncSummary> {
  const log = deps.logger ?? console.log;
  const loader = deps.loadPlaylist ?? loadSourcePlaylist;

  log(pc.cyan(`⏳ 正在拉取源歌单：${options.input}`));
  const playlist = await loader(options.input);
  log(pc.green(`✓ 已读取「${playlist.name}」，共 ${playlist.tracks.length} 首曲目`));

  const stateStore = new SyncStateStore(options.configDir);

  let client = deps.client;
  if (!client) {
    const saved = loadSavedSession(options.configDir);
    if (!options.dryRun) {
      if (!saved) {
        throw new Error('尚未登录网易云音乐，请先运行：qishui-to-netease login');
      }
      const verified = await verifySession(saved.cookie);
      if (!verified) {
        throw new Error('网易云登录态已失效，请重新运行：qishui-to-netease login');
      }
      log(pc.green(`✓ 已登录网易云账号：${verified.nickname} (UID: ${verified.userId})`));
      client = new NeteaseClient({
        session: verified,
        delayMinMs: options.delayMinMs,
        delayMaxMs: options.delayMaxMs,
      });
    } else {
      client = new NeteaseClient({
        session: saved,
        delayMinMs: options.delayMinMs,
        delayMaxMs: options.delayMaxMs,
      });
    }
  }

  let existingNeteaseIds = new Set<number>();
  let targetPlaylistId: number | null = null;

  if (!options.dryRun) {
    if (options.like) {
      existingNeteaseIds = await client.getLikedSongIds();
      log(pc.dim(`  已拉取网易云红心曲库：${existingNeteaseIds.size} 首（将自动去重）`));
    } else {
      const pl = await client.ensurePlaylist(options.playlistName);
      targetPlaylistId = pl.id;
      log(
        pc.dim(
          pl.created
            ? `  已自动新建私有歌单「${pl.name}」(ID: ${pl.id})`
            : `  将同步至已有歌单「${pl.name}」(ID: ${pl.id})`,
        ),
      );
      existingNeteaseIds = await client.getPlaylistTrackIds(pl.id);
      log(pc.dim(`  目标歌单当前已有 ${existingNeteaseIds.size} 首（将自动去重）`));
    }
  }

  const summary: SyncSummary = {
    playlistName: playlist.name,
    totalSource: playlist.tracks.length,
    skippedByState: 0,
    alreadyOnNetease: 0,
    synced: 0,
    wouldSync: 0,
    needsReview: [],
    unmatched: [],
    errors: [],
  };

  const tracksToProcess: SourceTrack[] = [];
  for (const track of playlist.tracks) {
    if (!options.force) {
      if (options.onlyNew ? stateStore.hasSeen(track.sourceId) : stateStore.isCompleted(track.sourceId)) {
        summary.skippedByState += 1;
        continue;
      }
    }
    tracksToProcess.push(track);
  }

  const limitedTracks =
    options.limit && options.limit > 0 ? tracksToProcess.slice(0, options.limit) : tracksToProcess;

  if (summary.skippedByState > 0) {
    log(pc.dim(`  本地增量状态已跳过 ${summary.skippedByState} 首历史已同步曲目`));
  }
  if (limitedTracks.length === 0) {
    log(pc.green('✓ 没有新增待同步曲目，一切已是最新！'));
    return summary;
  }

  log(pc.cyan(`🔍 开始匹配 ${limitedTracks.length} 首待处理曲目...`));

  const pendingPlaylistAdditions: Array<{ track: SourceTrack; song: NeteaseSong; score: number }> =
    [];
  const promptFn = deps.promptSelect ?? defaultPromptSelect;

  for (let i = 0; i < limitedTracks.length; i += 1) {
    const track = limitedTracks[i];
    if (!track) continue;

    const progress = `[${i + 1}/${limitedTracks.length}]`;
    const query = buildSearchQuery(track);

    try {
      const candidates = await client.searchSongs(query, 10);
      const match = matchTrack(track, candidates, options.minScore);

      let chosenSong: NeteaseSong | null = null;
      let chosenScore = match.best?.score ?? 0;

      if (match.confidence === 'high' && match.best) {
        chosenSong = match.best.song;
      } else if (match.confidence === 'medium' && match.best) {
        if (options.interactive && !options.dryRun) {
          chosenSong = await promptFn(match);
          if (!chosenSong) {
            summary.needsReview.push(match);
            log(pc.yellow(`  ${progress} 跳过复核：${track.title} - ${track.artists.join('/')}`));
            continue;
          }
        } else {
          summary.needsReview.push(match);
          if (!options.dryRun) {
            stateStore.set({
              sourceId: track.sourceId,
              sourceTitle: track.title,
              sourceArtists: track.artists,
              neteaseId: match.best.song.id,
              neteaseTitle: match.best.song.name,
              neteaseArtists: match.best.song.artists,
              score: chosenScore,
              status: 'needs_review',
              target: options.like ? 'like' : 'playlist',
              playlistName: options.like ? undefined : options.playlistName,
              updatedAt: new Date().toISOString(),
            });
          }
          log(
            pc.yellow(
              `  ${progress} [待复核 ${chosenScore}分] ${track.title} -> ${match.best.song.name} - ${match.best.song.artists.join('/')}`,
            ),
          );
          continue;
        }
      } else {
        summary.unmatched.push(match);
        if (!options.dryRun) {
          stateStore.set({
            sourceId: track.sourceId,
            sourceTitle: track.title,
            sourceArtists: track.artists,
            score: chosenScore,
            status: 'unmatched',
            target: options.like ? 'like' : 'playlist',
            playlistName: options.like ? undefined : options.playlistName,
            updatedAt: new Date().toISOString(),
          });
        }
        log(pc.red(`  ${progress} [未匹配 ${chosenScore}分] ${track.title} - ${track.artists.join('/')}`));
        continue;
      }

      if (!chosenSong) continue;

      if (options.dryRun) {
        summary.wouldSync += 1;
        log(
          pc.green(
            `  ${progress} [预览匹配 ${chosenScore}分] ${track.title} -> ${chosenSong.name} - ${chosenSong.artists.join('/')} (ID: ${chosenSong.id})`,
          ),
        );
        continue;
      }

      if (existingNeteaseIds.has(chosenSong.id)) {
        summary.alreadyOnNetease += 1;
        stateStore.set({
          sourceId: track.sourceId,
          sourceTitle: track.title,
          sourceArtists: track.artists,
          neteaseId: chosenSong.id,
          neteaseTitle: chosenSong.name,
          neteaseArtists: chosenSong.artists,
          score: chosenScore,
          status: 'already_exists',
          target: options.like ? 'like' : 'playlist',
          playlistName: options.like ? undefined : options.playlistName,
          updatedAt: new Date().toISOString(),
        });
        log(pc.dim(`  ${progress} [网易云已有] ${chosenSong.name} - ${chosenSong.artists.join('/')}`));
        continue;
      }

      if (options.like) {
        await client.likeSong(chosenSong.id);
        existingNeteaseIds.add(chosenSong.id);
        summary.synced += 1;
        stateStore.set({
          sourceId: track.sourceId,
          sourceTitle: track.title,
          sourceArtists: track.artists,
          neteaseId: chosenSong.id,
          neteaseTitle: chosenSong.name,
          neteaseArtists: chosenSong.artists,
          score: chosenScore,
          status: 'synced',
          target: 'like',
          updatedAt: new Date().toISOString(),
        });
        log(
          pc.green(
            `  ${progress} [已红心 ${chosenScore}分] ${chosenSong.name} - ${chosenSong.artists.join('/')}`,
          ),
        );
      } else {
        pendingPlaylistAdditions.push({ track, song: chosenSong, score: chosenScore });
        existingNeteaseIds.add(chosenSong.id);
        log(
          pc.green(
            `  ${progress} [待入歌单 ${chosenScore}分] ${chosenSong.name} - ${chosenSong.artists.join('/')}`,
          ),
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      summary.errors.push({ track, error: msg });
      log(pc.red(`  ${progress} [错误] ${track.title}: ${msg}`));
    }
  }

  if (!options.dryRun && !options.like && targetPlaylistId && pendingPlaylistAdditions.length > 0) {
    const ids = pendingPlaylistAdditions.map((p) => p.song.id);
    await client.addTracksToPlaylist(targetPlaylistId, ids);
    const now = new Date().toISOString();
    for (const item of pendingPlaylistAdditions) {
      summary.synced += 1;
      stateStore.set({
        sourceId: item.track.sourceId,
        sourceTitle: item.track.title,
        sourceArtists: item.track.artists,
        neteaseId: item.song.id,
        neteaseTitle: item.song.name,
        neteaseArtists: item.song.artists,
        score: item.score,
        status: 'synced',
        target: 'playlist',
        playlistName: options.playlistName,
        updatedAt: now,
      });
    }
    log(pc.green(`✓ 已批量写入 ${pendingPlaylistAdditions.length} 首歌曲至歌单「${options.playlistName}」`));
  }

  if (!options.dryRun) {
    stateStore.save();
  }

  if (options.reportPath) {
    const md = formatSyncReportMarkdown(playlist, summary, options);
    writeFileSync(options.reportPath, md, 'utf8');
    log(pc.cyan(`📝 同步报告已保存至：${options.reportPath}`));
  }

  return summary;
}
