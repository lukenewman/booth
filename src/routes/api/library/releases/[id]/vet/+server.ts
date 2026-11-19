import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { applyLocal } from '$lib/server/edits/live';

export const PUT: RequestHandler = async ({ params }) =>
  json(applyLocal(getDb(), { type: 'release.vet', releaseId: params.id, vetted: true }));

export const DELETE: RequestHandler = async ({ params }) =>
  json(applyLocal(getDb(), { type: 'release.vet', releaseId: params.id, vetted: false }));
