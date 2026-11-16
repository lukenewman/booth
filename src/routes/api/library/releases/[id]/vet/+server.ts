import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { setReleaseVetted } from '$lib/server/library/annotations';
import { recordAnnotation } from '$lib/server/backup';
import { writeReleaseSoon } from '$lib/server/library/ownedWritesLive';

export const PUT: RequestHandler = async ({ params }) => {
  const db = getDb();
  const result = setReleaseVetted(db, params.id, true);
  recordAnnotation(db, 'release', params.id, 'vet', result.vettedAt);
  writeReleaseSoon(db, params.id);
  return json(result);
};

export const DELETE: RequestHandler = async ({ params }) => {
  const db = getDb();
  recordAnnotation(db, 'release', params.id, 'unvet', null);
  const result = setReleaseVetted(db, params.id, false);
  writeReleaseSoon(db, params.id);
  return json(result);
};
