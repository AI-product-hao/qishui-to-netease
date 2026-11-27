import { Command } from 'commander';
import pc from 'picocolors';
import { clearSavedSession, loadSavedSession, loginWithQrCode, verifySession } from './netease/auth.js';
import { SyncStateStore } from './core/state.js';
import { runSync } from './core/sync.js';
import {
  formatWeekdayZh,
  getLaunchdStatus,
  installLaunchdAgent,
  parseTimeHHMM,
  parseWeekday,
  uninstallLaunchdAgent,
} from './schedule/launchd.js';
import { getLogDir } from './utils/config.js';

const program = new Command();

program
  .name('qishui-to-netease')
  .description('将汽水音乐「我喜欢的音乐」或公开歌单自动搜索匹配并收藏至网易云音乐')
  .version('0.1.0');

program
  .command('login')
  .description('通过官方手机 App 扫码登录网易云音乐（会话安全保存于本地）')
  .action(async () => {
    try {
      const session = await loginWithQrCode();
      const vipLabel = session.vipType > 0 ? pc.yellow(' [VIP 会员]') : '';
      console.log(pc.green(`\n✓ 登录成功！欢迎你，${session.nickname} (UID: ${session.userId})${vipLabel}`));
    } catch (err) {
      console.error(pc.red(`✗ 登录失败：${err instanceof Error ? err.message : String(err)}`));
      process.exitCode = 1;
    }
  });

program
  .command('logout')
  .description('清除本地保存的网易云音乐登录态')
  .action(() => {
    const cleared = clearSavedSession();
    if (cleared) {
      console.log(pc.green('✓ 已清除本地网易云音乐登录会话。'));
    } else {
      console.log(pc.dim('本地当前无已保存的登录会话。'));
    }
  });

program
  .command('status')
  .description('查看当前网易云登录状态与本地增量同步统计')
  .action(async () => {
    const saved = loadSavedSession();
    if (!saved) {
      console.log(pc.yellow('网易云登录态：未登录（运行 qishui-to-netease login 扫码登录）'));
    } else {
      const verified = await verifySession(saved.cookie);
      if (verified) {
        console.log(
          pc.green(
            `网易云登录态：已登录 ${verified.nickname} (UID: ${verified.userId}, VIP: ${verified.vipType > 0 ? '是' : '否'})`,
          ),
        );
      } else {
        console.log(pc.red('网易云登录态：本地会话已过期，请重新执行 login'));
      }
    }

    const stats = new SyncStateStore().stats();
    console.log(
      `\n本地同步记录：共 ${stats.total} 首（已收藏 ${stats.synced} / 网易云已有 ${stats.alreadyExists} / 未匹配 ${stats.unmatched}）`,
    );
  });

program
  .command('sync')
  .description('从汽水音乐分享链接（或本地 .txt/.csv/.json 文件）同步曲目到网易云音乐')
  .argument('<input>', '汽水音乐歌单分享链接（或完整分享文案），或本地文件路径')
  .option('--dry-run', '仅搜索匹配并预览结果，不修改网易云账号数据', false)
  .option('--like', '直接点亮网易云「我喜欢的音乐（红心）」（默认写入指定歌单）', false)
  .option('--playlist <name>', '同步目标歌单名称（未使用 --like 时生效）', '汽水音乐同步')
  .option('-i, --interactive', '遇到 60-84 分中置信度曲目时在终端手动确认', false)
  .option('--min-score <number>', '自动收藏的最低匹配分数（0-100）', '85')
  .option('--force', '忽略本地增量状态，重新检查全部源曲目', false)
  .option('--only-new', '严格仅同步上次运行后新加入汽水的曲目（自动跳过所有历史已处理曲目，包括已删除/未匹配/待复核）', false)
  .option('--limit <number>', '本次最多处理的未同步曲目数量（适合小批量试跑）')
  .option('--delay-min <ms>', 'API 请求最小间隔毫秒数', '800')
  .option('--delay-max <ms>', 'API 请求最大间隔毫秒数', '1600')
  .option('--report <path>', '导出 Markdown 同步报告文件路径（如 ./sync-report.md）')
  .action(async (input: string, opts) => {
    try {
      const summary = await runSync({
        input,
        dryRun: Boolean(opts.dryRun),
        like: Boolean(opts.like),
        playlistName: String(opts.playlist || '汽水音乐同步'),
        interactive: Boolean(opts.interactive),
        minScore: Number(opts.minScore ?? 85),
        force: Boolean(opts.force),
        onlyNew: Boolean(opts.onlyNew),
        limit: opts.limit ? Number(opts.limit) : undefined,
        delayMinMs: Number(opts.delayMin ?? 800),
        delayMaxMs: Number(opts.delayMax ?? 1600),
        reportPath: opts.report ? String(opts.report) : undefined,
      });

      console.log(pc.bold('\n========== 同步汇总 =========='));
      console.log(`源歌单曲目：${summary.totalSource} 首`);
      console.log(`本地增量跳过：${summary.skippedByState} 首`);
      if (opts.dryRun) {
        console.log(pc.green(`预计可自动收藏：${summary.wouldSync} 首（Dry-Run 模式未写入）`));
      } else {
        console.log(pc.dim(`网易云已存在：${summary.alreadyOnNetease} 首`));
        console.log(pc.green(`本次成功收藏：${summary.synced} 首`));
      }
      console.log(pc.yellow(`待人工复核：${summary.needsReview.length} 首`));
      console.log(pc.red(`未找到/无版权：${summary.unmatched.length} 首`));
      if (summary.errors.length > 0) {
        console.log(pc.red(`异常失败：${summary.errors.length} 首`));
      }
    } catch (err) {
      console.error(pc.red(`\n✗ 同步失败：${err instanceof Error ? err.message : String(err)}`));
      process.exitCode = 1;
    }
  });

const scheduleCmd = program
  .command('schedule')
  .description('管理 macOS launchd 定时自动同步任务（每天自动增量拉取汽水喜欢并同步到网易云）');

scheduleCmd
  .command('install')
  .description('生成并加载 macOS launchd 定时任务（~/Library/LaunchAgents/com.qishui-to-netease.sync.plist）')
  .argument('<input>', '汽水音乐「我喜欢的音乐」公开分享链接')
  .option('--time <HH:MM>', '自动执行时间（24 小时制）', '21:00')
  .option('--weekday <day>', '按周执行（0/7/sun/周日 ~ 6/sat/周六；不传则每天执行）')
  .option('--like', '直接点亮网易云「我喜欢的音乐（红心）」（默认写入歌单）', false)
  .option('--playlist <name>', '同步目标歌单名称（未使用 --like 时生效）', '汽水音乐同步')
  .option('--min-score <number>', '自动收藏的最低匹配分数（0-100）', '85')
  .option('--dry-run', '仅打印生成的 plist 配置，不写入系统也不加载', false)
  .action((input: string, opts) => {
    try {
      const { hour, minute } = parseTimeHHMM(String(opts.time ?? '21:00'));
      const weekday = opts.weekday !== undefined ? parseWeekday(String(opts.weekday)) : undefined;
      const res = installLaunchdAgent(
        {
          input,
          hour,
          minute,
          weekday,
          like: Boolean(opts.like),
          playlistName: String(opts.playlist || '汽水音乐同步'),
          minScore: Number(opts.minScore ?? 85),
        },
        Boolean(opts.dryRun),
      );

      if (opts.dryRun) {
        console.log(pc.cyan(`# 预览 plist (${res.plistPath})\n`));
        console.log(res.plistContent);
        return;
      }

      const timeDisplay = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
      const cadenceDisplay =
        weekday !== undefined ? `每${formatWeekdayZh(weekday)} ${timeDisplay}` : `每天 ${timeDisplay}`;
      console.log(pc.green(`✓ macOS launchd 定时任务已安装并启动！`));
      console.log(`  执行频率：${cadenceDisplay}`);
      console.log(`  目标模式：${opts.like ? '网易云「我喜欢的音乐（红心）」' : `歌单「${opts.playlist}」`}`);
      console.log(`  配置文件：${res.plistPath}`);
      console.log(`  运行日志：${getLogDir()}`);
    } catch (err) {
      console.error(pc.red(`✗ 安装定时任务失败：${err instanceof Error ? err.message : String(err)}`));
      process.exitCode = 1;
    }
  });

scheduleCmd
  .command('status')
  .description('查看 macOS launchd 定时任务状态')
  .action(() => {
    const status = getLaunchdStatus();
    console.log(`配置文件：${status.plistPath} (${status.installed ? pc.green('已生成') : pc.yellow('未生成')})`);
    console.log(`运行状态：${status.loaded ? pc.green('已加载 (launchd active)') : pc.yellow('未加载')}`);
    console.log(`日志目录：${getLogDir()}`);
  });

scheduleCmd
  .command('uninstall')
  .description('卸载并删除 macOS launchd 定时任务')
  .action(() => {
    const res = uninstallLaunchdAgent();
    if (res.removed) {
      console.log(pc.green(`✓ 已卸载并删除定时任务：${res.plistPath}`));
    } else {
      console.log(pc.dim(`未找到已安装的定时任务文件：${res.plistPath}`));
    }
  });

program.parseAsync(process.argv);
