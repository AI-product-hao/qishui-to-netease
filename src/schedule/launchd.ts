import { execFileSync } from 'node:child_process';
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { ensureDir, getLogDir } from '../utils/config.js';

export const LAUNCHD_LABEL = 'com.qishui-to-netease.sync';

export interface LaunchdScheduleOptions {
  /** Qishui share URL or local playlist file */
  input: string;
  /** Daily run hour (0-23, default: 21) */
  hour: number;
  /** Daily run minute (0-59, default: 0) */
  minute: number;
  /** Optional day of week (0 or 7 = Sunday, 1 = Monday, ..., 6 = Saturday). Omit for daily. */
  weekday?: number;
  /** Sync directly to NetEase Liked Songs (红心) */
  like: boolean;
  /** Target playlist name when like=false */
  playlistName: string;
  /** Minimum match score (default: 85) */
  minScore: number;
  /** Override node executable path (defaults to process.execPath) */
  nodePath?: string;
  /** Override CLI entry script path (defaults to resolved dist/cli.js) */
  cliPath?: string;
  /** Override LaunchAgents directory (for testing) */
  launchAgentsDir?: string;
  /** Override config directory for logs */
  configDir?: string;
}

export function getLaunchAgentsDir(override?: string): string {
  return override ?? join(homedir(), 'Library', 'LaunchAgents');
}

export function getPlistPath(launchAgentsDir?: string): string {
  return join(getLaunchAgentsDir(launchAgentsDir), `${LAUNCHD_LABEL}.plist`);
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function parseTimeHHMM(timeStr: string): { hour: number; minute: number } {
  const match = timeStr.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) {
    throw new Error(`时间格式无效 "${timeStr}"，请使用 HH:MM 格式（例如 21:00 或 08:30）。`);
  }
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    throw new Error(`时间超出范围 "${timeStr}"，小时需为 0-23，分钟需为 0-59。`);
  }
  return { hour, minute };
}

const WEEKDAY_MAP: Record<string, number> = {
  '0': 0,
  '7': 0,
  sun: 0,
  sunday: 0,
  周日: 0,
  星期日: 0,
  星期天: 0,
  '1': 1,
  mon: 1,
  monday: 1,
  周一: 1,
  星期一: 1,
  '2': 2,
  tue: 2,
  tuesday: 2,
  周二: 2,
  星期二: 2,
  '3': 3,
  wed: 3,
  wednesday: 3,
  周三: 3,
  星期三: 3,
  '4': 4,
  thu: 4,
  thursday: 4,
  周四: 4,
  星期四: 4,
  '5': 5,
  fri: 5,
  friday: 5,
  周五: 5,
  星期五: 5,
  '6': 6,
  sat: 6,
  saturday: 6,
  周六: 6,
  星期六: 6,
};

const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

export function parseWeekday(raw: string): number {
  const key = raw.trim().toLowerCase();
  const parsed = WEEKDAY_MAP[key];
  if (parsed === undefined) {
    throw new Error(
      `星期格式无效 "${raw}"，支持 0-7、sun-sat 或 周日-周六（0/7 表示周日）。`,
    );
  }
  return parsed;
}

export function formatWeekdayZh(weekday: number): string {
  return WEEKDAY_LABELS[weekday % 7] ?? '周日';
}

export function buildLaunchdPlist(options: LaunchdScheduleOptions): string {
  const nodeBin = options.nodePath ?? process.execPath;
  const cliScript = options.cliPath ?? resolve(process.argv[1] ?? join(process.cwd(), 'dist', 'cli.js'));
  const logDir = getLogDir(options.configDir);
  const stdoutLog = join(logDir, 'launchd.out.log');
  const stderrLog = join(logDir, 'launchd.err.log');

  const programArgs = [
    nodeBin,
    cliScript,
    'sync',
    options.input,
    '--only-new',
    '--min-score',
    String(options.minScore),
  ];

  if (options.like) {
    programArgs.push('--like');
  } else {
    programArgs.push('--playlist', options.playlistName);
  }

  const argsXml = programArgs
    .map((arg) => `      <string>${escapeXml(arg)}</string>`)
    .join('\n');

  const nodeBinDir = dirname(nodeBin);
  const envPath = `${nodeBinDir}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`;

  const weekdayXml =
    options.weekday !== undefined
      ? `    <key>Weekday</key>\n    <integer>${options.weekday % 7}</integer>\n`
      : '';

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCHD_LABEL}</string>

  <key>ProgramArguments</key>
  <array>
${argsXml}
  </array>

  <key>StartCalendarInterval</key>
  <dict>
${weekdayXml}    <key>Hour</key>
    <integer>${options.hour}</integer>
    <key>Minute</key>
    <integer>${options.minute}</integer>
  </dict>

  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${escapeXml(envPath)}</string>
    <key>LANG</key>
    <string>zh_CN.UTF-8</string>
  </dict>

  <key>StandardOutPath</key>
  <string>${escapeXml(stdoutLog)}</string>

  <key>StandardErrorPath</key>
  <string>${escapeXml(stderrLog)}</string>

  <key>RunAtLoad</key>
  <false/>
</dict>
</plist>
`;
}

function getGuiDomain(): string {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
  return `gui/${uid}`;
}

export function installLaunchdAgent(
  options: LaunchdScheduleOptions,
  dryRun = false,
): { plistPath: string; plistContent: string; loaded: boolean } {
  if (process.platform !== 'darwin' && !dryRun) {
    throw new Error('launchd 定时任务仅支持 macOS。Linux 用户可使用 cron，Windows 用户可使用任务计划程序。');
  }

  const plistPath = getPlistPath(options.launchAgentsDir);
  const plistContent = buildLaunchdPlist(options);

  if (dryRun) {
    return { plistPath, plistContent, loaded: false };
  }

  ensureDir(getLaunchAgentsDir(options.launchAgentsDir));
  ensureDir(getLogDir(options.configDir));
  writeFileSync(plistPath, plistContent, 'utf8');

  const domain = getGuiDomain();
  // Unload existing agent if already registered (ignore errors if not loaded)
  try {
    execFileSync('launchctl', ['bootout', `${domain}/${LAUNCHD_LABEL}`], { stdio: 'ignore' });
  } catch {
    // ignore
  }

  execFileSync('launchctl', ['bootstrap', domain, plistPath], { stdio: 'pipe' });
  return { plistPath, plistContent, loaded: true };
}

export function uninstallLaunchdAgent(launchAgentsDir?: string): {
  plistPath: string;
  removed: boolean;
} {
  const plistPath = getPlistPath(launchAgentsDir);
  if (process.platform === 'darwin') {
    const domain = getGuiDomain();
    try {
      execFileSync('launchctl', ['bootout', `${domain}/${LAUNCHD_LABEL}`], { stdio: 'ignore' });
    } catch {
      // ignore if not loaded
    }
  }
  if (existsSync(plistPath)) {
    unlinkSync(plistPath);
    return { plistPath, removed: true };
  }
  return { plistPath, removed: false };
}

export function getLaunchdStatus(launchAgentsDir?: string): {
  plistPath: string;
  installed: boolean;
  loaded: boolean;
  details: string;
} {
  const plistPath = getPlistPath(launchAgentsDir);
  const installed = existsSync(plistPath);

  if (process.platform !== 'darwin') {
    return { plistPath, installed, loaded: false, details: '非 macOS 系统' };
  }

  const domain = getGuiDomain();
  try {
    const output = execFileSync('launchctl', ['print', `${domain}/${LAUNCHD_LABEL}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { plistPath, installed, loaded: true, details: output };
  } catch {
    return { plistPath, installed, loaded: false, details: '未在 launchd 中加载' };
  }
}
