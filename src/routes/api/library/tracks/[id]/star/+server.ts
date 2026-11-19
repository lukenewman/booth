import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { applyLocal } from '$lib/server/edits/live';

export const PUT: RequestHandler = async ({ params }) =>
  json(applyLocal(getDb(), { type: 'track.star', trackId: params.id, starred: true }));

export const DELETE: RequestHandler = async ({ params }) =>
  json(applyLocal(getDb(), { type: 'track.star', trackId: params.id, starred: false }));
