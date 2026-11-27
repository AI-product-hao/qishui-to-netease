import { unlinkSync, existsSync } from 'node:fs';
import qrcode from 'qrcode-terminal';
import type { NeteaseSession } from '../types.js';
import { getSessionPath, readJsonSafe, sleep, writeJsonSecure } from '../utils/config.js';
import { ncmApi } from './api.js';

export function loadSavedSession(configDir?: string): NeteaseSession | null {
  return readJsonSafe<NeteaseSession>(getSessionPath(configDir));
}

export function clearSavedSession(configDir?: string): boolean {
  const sessionPath = getSessionPath(configDir);
  if (!existsSync(sessionPath)) return false;
  unlinkSync(sessionPath);
  return true;
}

export async function verifySession(cookie: string): Promise<NeteaseSession | null> {
  try {
    const res = await ncmApi.login_status({ cookie });
    const data = (res.body?.data ?? res.body) as Record<string, unknown> | undefined;
    const profile = data?.profile as Record<string, unknown> | undefined;
    const account = data?.account as Record<string, unknown> | undefined;

    const userId = Number(profile?.userId ?? account?.id ?? 0);
    if (!userId || Number.isNaN(userId)) {
      return null;
    }

    return {
      cookie,
      userId,
      nickname: String(profile?.nickname ?? `用户_${userId}`),
      vipType: Number(profile?.vipType ?? account?.vipType ?? 0),
      updatedAt: new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export async function loginWithQrCode(configDir?: string): Promise<NeteaseSession> {
  const keyRes = await ncmApi.login_qr_key({ timestamp: Date.now() });
  const keyData = (keyRes.body?.data ?? keyRes.body) as Record<string, unknown> | undefined;
  const unikey = String(keyData?.unikey ?? '');

  if (!unikey) {
    throw new Error('获取网易云登录二维码 Key 失败，请稍后重试。');
  }

  const qrRes = await ncmApi.login_qr_create({
    key: unikey,
    qrimg: false,
    timestamp: Date.now(),
  });
  const qrData = (qrRes.body?.data ?? qrRes.body) as Record<string, unknown> | undefined;
  const qrUrl = String(qrData?.qrurl ?? '');

  if (!qrUrl) {
    throw new Error('生成网易云登录二维码失败。');
  }

  console.log('\n请使用手机「网易云音乐 App」扫描下方二维码登录：\n');
  qrcode.generate(qrUrl, { small: true });
  console.log(`\n如果终端二维码显示变形，也可复制此链接生成二维码扫码：\n${qrUrl}\n`);

  let lastCode = 0;
  const deadline = Date.now() + 180_000;

  while (Date.now() < deadline) {
    await sleep(2500);
    const checkRes = await ncmApi.login_qr_check({
      key: unikey,
      timestamp: Date.now(),
      noCookie: true,
    });
    const code = Number(checkRes.body?.code ?? 0);

    if (code === 800) {
      throw new Error('二维码已过期，请重新运行 login 命令。');
    }
    if (code === 802 && lastCode !== 802) {
      console.log('已扫码，请在手机网易云 App 上点击「确认登录」...');
    }
    if (code === 803) {
      const cookie = String(checkRes.body?.cookie ?? '');
      if (!cookie) {
        throw new Error('登录成功但未收到有效 Cookie，请重试。');
      }
      const verified = await verifySession(cookie);
      if (!verified) {
        throw new Error('收到 Cookie 但登录态校验失败，请重试。');
      }
      writeJsonSecure(getSessionPath(configDir), verified, 0o600);
      return verified;
    }

    lastCode = code;
  }

  throw new Error('扫码登录超时（3 分钟），请重新运行 login 命令。');
}
