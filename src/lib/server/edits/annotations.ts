import type { Database } from 'bun:sqlite';
import type { JournalMeta } from '$lib/server/backup/journal';
import { MAX_TAPPED_BPM, MIN_TAPPED_BPM, setReleaseVetted, setTrackNote, setTrackStar, setTrackTappedBpm } from '$lib/server/library/annotations';
import { pinStyleColor } from '$lib/server/genres/colors';
import { setManualTags, TagValidationError } from '$lib/server/genres/manual';
import { applied, missing, refused, type ApplyDeps, type ApplyResult } from './result';
import type { AnnotationEdit } from './types';

const trackExists = (db: Database, id: string) => !!db.prepare(`SELECT 1 FROM track WHERE id = ?`).get(id);
const releaseExists = (db: Database, id: string) => !!db.prepare(`SELECT 1 FROM release WHERE id = ?`).get(id);

/**
 * Stars, notes, tapped tempo, vetting, genres and style colours. Mirrors what
 * the desktop routes did before they called applyEdit, including journalling
 * an unstar, unvet or cleared genres *before* the change, while the row still
 * has the names a rebuilt database needs to replay it.
 */
export function applyAnnotation(db: Database, body: AnnotationEdit, meta: Required<JournalMeta>, deps: ApplyDeps): ApplyResult {
  const j = deps.journal;
  switch (body.type) {
    case 'track.star': {
      if (!trackExists(db, body.trackId)) return missing(`track not found: ${body.trackId}`);
      if (!body.starred) j.annotation(db, 'track', body.trackId, 'unstar', null, meta);
      const r = setTrackStar(db, body.trackId, body.starred);
      if (body.starred) j.annotation(db, 'track', body.trackId, 'star', r.starredAt, meta);
      deps.ownedWrites.tracks(db, [body.trackId]);
      return applied(r);
    }
    case 'track.note': {
      if (!trackExists(db, body.trackId)) return missing(`track not found: ${body.trackId}`);
      const r = setTrackNote(db, body.trackId, body.note);
      j.annotation(db, 'track', body.trackId, 'note', r.note, meta);
      deps.ownedWrites.tracks(db, [body.trackId]);
      return applied(r);
    }
    case 'track.bpm': {
      if (body.bpm !== null && (!Number.isFinite(body.bpm) || body.bpm < MIN_TAPPED_BPM || body.bpm > MAX_TAPPED_BPM)) {
        return refused(`bpm must be between ${MIN_TAPPED_BPM} and ${MAX_TAPPED_BPM}`);
      }
      if (!trackExists(db, body.trackId)) return missing(`track not found: ${body.trackId}`);
      const r = setTrackTappedBpm(db, body.trackId, body.bpm);
      j.annotation(db, 'track', body.trackId, 'bpm', r.tappedBpm === null ? null : String(r.tappedBpm), meta);
      deps.ownedWrites.tracks(db, [body.trackId]);
      return applied(r);
    }
    case 'release.vet': {
      if (!releaseExists(db, body.releaseId)) return missing(`release not found: ${body.releaseId}`);
      if (!body.vetted) j.annotation(db, 'release', body.releaseId, 'unvet', null, meta);
      const r = setReleaseVetted(db, body.releaseId, body.vetted);
      if (body.vetted) j.annotation(db, 'release', body.releaseId, 'vet', r.vettedAt, meta);
      deps.ownedWrites.release(db, body.releaseId);
      return applied(r);
    }
    case 'release.tags': {
      if (!releaseExists(db, body.releaseId)) return missing(`release not found: ${body.releaseId}`);
      if (body.tags === null) {
        j.annotation(db, 'release', body.releaseId, 'tags', null, meta);
        return applied(setManualTags(db, body.releaseId, null));
      }
      try {
        const r = setManualTags(db, body.releaseId, body.tags);
        j.annotation(db, 'release', body.releaseId, 'tags', JSON.stringify({ genres: r.genres, styles: r.styles }), meta);
        return applied(r);
      } catch (e) {
        if (e instanceof TagValidationError) return refused(e.message);
        throw e;
      }
    }
    case 'style.color': {
      const style = body.style.trim();
      if (!style) return refused('bad style');
      try {
        pinStyleColor(db, style, body.slot);
      } catch (e) {
        if (e instanceof RangeError) return refused(e.message);
        throw e;
      }
      j.styleColor(style, body.slot, meta);
      return applied({ ok: true });
    }
  }
}
