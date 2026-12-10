import type { Database } from 'bun:sqlite';
import type { FileScanSummary } from '../library/fileList';

export type EntityKind = 'track' | 'release' | 'artist';

export interface SourceTrack {
  externalId: string;
  title: string;
  artist: string;
  album?: string;
  durationMs?: number;
  position?: string;
  filePath?: string;
  releaseExternalId?: string;
  facets?: Record<string, unknown>;
  externalUrl?: string;
  /**
   * The external id is a durable identity for this record, not a label that
   * can be renumbered: resolve by it before any weaker key. Set by the local
   * source, whose ids are file-list rows that survive moves and retags.
   */
  durableId?: boolean;
}

export interface SourceRelease {
  externalId: string;
  title: string;
  artist: string;
  year?: number;
  country?: string;
  label?: string;
  catno?: string;
  thumbUrl?: string;
  coverUrl?: string;
  facets?: Record<string, unknown>;
  externalUrl?: string;
}

/**
 * Provenance of the data an adapter read this run. File-backed adapters report
 * it so a run whose input never changed can be flagged rather than reported as
 * a clean success — a frozen input otherwise looks identical to "nothing new".
 */
export interface SyncInput {
  /** Absolute path of the file the adapter parsed. */
  path: string;
  /** Filesystem mtime of that file, ISO. */
  mtime: string;
  /** Timestamp the file stamps on itself, when the format carries one. */
  generatedAt?: string;
}

/**
 * What a drop-folder pass did, reported so the sync-run history distinguishes
 * "nothing was dropped" from "something was dropped and failed to import".
 * Only the local source populates it.
 */
export interface IngestReport {
  /** Files moved out of the inbox into the library this run. */
  ingested: number;
  /** Files still settling — picked up on a later pass. */
  waiting: number;
  failed: { path: string; error: string; zip?: string }[];
  /** Total ingested files the library tree now holds. */
  tracked: number;
  /** Drops whose audio Booth already had, left in the drop folder's "Already in Booth" folder. */
  alreadyHave?: number;
  /** What the drop brought in, by album. Absent on runs recorded before it was kept. */
  added?: { artist: string; album: string | null; tracks: number }[];
  /** Base names of the drops Booth already had. Absent on older runs. */
  alreadyHaveNames?: string[];
  /** Zips whose tracks all went in, moved to the Trash (BOO-290). Absent on older runs. */
  unzipped?: string[];
  /** Dropped folders whose tracks all went in, moved to the Trash with their leftovers (BOO-292). Absent on older runs. */
  cleared?: string[];
}

export interface SyncResult {
  tracks: SourceTrack[];
  releases: SourceRelease[];
  input?: SyncInput;
  ingest?: IngestReport;
  /** What the file list did this run. Only the local source populates it. */
  files?: FileScanSummary;
  /** Local source: the file-list ids this sync asked about, for findings. */
  fileIds?: string[];
  /** Local source: files under offline folders, which findings leave alone. */
  offlineFileIds?: string[];
  /** Local source: each folder source, its file count and whether it could be read. */
  folders?: { root: string; files: number; online: boolean }[];
}

export interface MusicSource {
  readonly id: string;
  readonly name: string;
  readonly contributes: EntityKind[];
  /** True for adapters whose `sync()` throws `NotImplementedError`. */
  readonly isStub?: boolean;
  sync(): Promise<SyncResult>;
}

export interface CollectionWritable {
  addToCollection(args: {
    entityId: string;
  }): Promise<{ externalId: string; instanceId?: string }>;
  removeFromCollection(args: {
    entityId: string;
    instanceId?: string;
  }): Promise<void>;
}

export class NotImplementedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotImplementedError';
  }
}

export type TrackStream =
  | { kind: 'file'; path: string; mimeType: string }
  | { kind: 'redirect'; url: string };

export interface Playable {
  resolveTrackStream(entityId: string, db: Database): Promise<TrackStream | null>;
}

export function isPlayable(source: MusicSource): source is MusicSource & Playable {
  return typeof (source as unknown as Record<string, unknown>).resolveTrackStream === 'function';
}
