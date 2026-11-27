/** "Mark ready" per audio file. Pure SQL (cloud-safe). Cleared when the file changes on disk (the local scan). */
import type { Database } from 'bun:sqlite';
import { clearByAudio, rowsByAudio, saveByAudio, type AudioRef } from './perAudio';

export const readyMarksFor = (db: Database, files: AudioRef[]): Set<string> => new Set(rowsByAudio(db, 'ready_mark', files).keys());
export const markReady = (db: Database, file: AudioRef) => saveByAudio(db, 'ready_mark', file, {});
export const clearReady = (db: Database, file: AudioRef) => clearByAudio(db, 'ready_mark', file);
