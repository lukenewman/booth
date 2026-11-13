import type { MusicSource, Playable } from '../types';
import type { Database } from 'bun:sqlite';
import { syncITunesLibrary } from './sync';
import { mimeFromPath } from '../../audioMime';

export const localSource: MusicSource & Playable = {
  id: 'local',
  name: 'Local',
  contributes: ['track', 'release'],
  sync: syncITunesLibrary,
  async resolveTrackStream(entityId: string, db: Database) {
    const row = db
      .prepare(
        `SELECT key_value FROM match_key
         WHERE entity_kind='track' AND entity_id=? AND key_type='file_path'`,
      )
      .get(entityId) as { key_value: string } | undefined;
    if (!row) return null;
    return { kind: 'file' as const, path: row.key_value, mimeType: mimeFromPath(row.key_value) };
  },
};
