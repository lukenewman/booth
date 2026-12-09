/**
 * Where Booth's ffmpeg and ffprobe live (BOO-248). The desktop app and the
 * Intel zip ship their own and say where through BOOTH_FFMPEG / BOOTH_FFPROBE.
 * Without those (`bun dev`, the server run by hand) it's Homebrew's copy, looked
 * up by folder because an app opened from the Dock gets a PATH without
 * Homebrew in it, and last whatever PATH finds.
 */
import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

const HOMEBREW = ['/opt/homebrew/bin', '/usr/local/bin'];

function find(name: 'ffmpeg' | 'ffprobe', envKey: string): string {
	const set = process.env[envKey];
	if (set && existsSync(set)) return set;
	for (const dir of HOMEBREW) {
		const p = join(dir, name);
		if (existsSync(p)) return p;
	}
	return Bun.which(name) ?? name;
}

let ffmpeg: string | null = null;
let ffprobe: string | null = null;

export const ffmpegPath = (): string => (ffmpeg ??= find('ffmpeg', 'BOOTH_FFMPEG'));
export const ffprobePath = (): string => (ffprobe ??= find('ffprobe', 'BOOTH_FFPROBE'));

/** Whether there's an ffmpeg to run at all: a bare name means nothing was found. */
export const ffmpegFound = (): boolean => isAbsolute(ffmpegPath());
