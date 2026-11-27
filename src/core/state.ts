import type { SyncRecord, SyncStateFile } from '../types.js';
import { getStatePath, readJsonSafe, writeJsonSecure } from '../utils/config.js';

const CURRENT_VERSION = 1;

export class SyncStateStore {
  private readonly filePath: string;
  private state: SyncStateFile;

  constructor(configDir?: string) {
    this.filePath = getStatePath(configDir);
    const loaded = readJsonSafe<SyncStateFile>(this.filePath);
    if (loaded && loaded.version === CURRENT_VERSION && loaded.records) {
      this.state = loaded;
    } else {
      this.state = { version: CURRENT_VERSION, records: {} };
    }
  }

  get(sourceId: string): SyncRecord | undefined {
    return this.state.records[sourceId];
  }

  isCompleted(sourceId: string): boolean {
    const rec = this.state.records[sourceId];
    return rec?.status === 'synced' || rec?.status === 'already_exists';
  }

  hasSeen(sourceId: string): boolean {
    return Boolean(this.state.records[sourceId]);
  }

  set(record: SyncRecord): void {
    this.state.records[record.sourceId] = record;
  }

  save(): void {
    writeJsonSecure(this.filePath, this.state, 0o600);
  }

  allRecords(): SyncRecord[] {
    return Object.values(this.state.records);
  }

  stats(): {
    total: number;
    synced: number;
    alreadyExists: number;
    unmatched: number;
    skipped: number;
  } {
    const records = this.allRecords();
    return {
      total: records.length,
      synced: records.filter((r) => r.status === 'synced').length,
      alreadyExists: records.filter((r) => r.status === 'already_exists').length,
      unmatched: records.filter((r) => r.status === 'unmatched').length,
      skipped: records.filter((r) => r.status === 'skipped').length,
    };
  }
}
