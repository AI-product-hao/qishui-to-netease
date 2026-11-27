import { mkdirSync, chmodSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const APP_NAME = 'qishui-to-netease';

export function getConfigDir(override?: string): string {
  if (override) return override;
  const xdg = process.env.XDG_CONFIG_HOME;
  if (xdg) return join(xdg, APP_NAME);
  return join(homedir(), '.config', APP_NAME);
}

export function getSessionPath(configDir?: string): string {
  return join(getConfigDir(configDir), 'session.json');
}

export function getStatePath(configDir?: string): string {
  return join(getConfigDir(configDir), 'state.json');
}

export function getLogDir(configDir?: string): string {
  return join(getConfigDir(configDir), 'logs');
}

export function ensureDir(dirPath: string): void {
  if (!existsSync(dirPath)) {
    mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  }
}

export function writeJsonSecure(filePath: string, data: unknown, mode = 0o600): void {
  ensureDir(dirname(filePath));
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode });
  try {
    chmodSync(filePath, mode);
  } catch {
    // Ignore chmod failures on non-POSIX filesystems
  }
}

export function readJsonSafe<T>(filePath: string): T | null {
  if (!existsSync(filePath)) return null;
  try {
    const raw = readFileSync(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function sleepWithJitter(minMs: number, maxMs: number): Promise<void> {
  if (maxMs <= 0) return;
  const lo = Math.max(0, Math.min(minMs, maxMs));
  const hi = Math.max(lo, maxMs);
  const ms = Math.floor(lo + Math.random() * (hi - lo + 1));
  if (ms > 0) {
    await sleep(ms);
  }
}
