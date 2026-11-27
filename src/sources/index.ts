import { existsSync } from 'node:fs';
import type { SourcePlaylist } from '../types.js';
import { extractQishuiUrl, fetchQishuiPlaylist } from './qishui.js';
import { loadLocalPlaylistFile } from './text.js';

export async function loadSourcePlaylist(input: string): Promise<SourcePlaylist> {
  if (existsSync(input)) {
    return loadLocalPlaylistFile(input);
  }
  if (extractQishuiUrl(input)) {
    return fetchQishuiPlaylist(input);
  }
  throw new Error(
    `无法识别输入源 "${input}"。请提供汽水音乐分享链接，或本地 .txt / .csv / .json 歌单文件路径。`,
  );
}
