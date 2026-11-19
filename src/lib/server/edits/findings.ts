import type { Database } from 'bun:sqlite';
import { refused, type ApplyResult } from './result';
import type { FindingEdit } from './types';

/** Settling a finding by a decision. Task 8 of the groundwork plan fills this in. */
export function applyFinding(_db: Database, body: FindingEdit): ApplyResult {
  return refused(`${body.type} is not supported yet`, 400);
}
