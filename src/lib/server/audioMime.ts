export function mimeFromPath(p: string): string {
  const ext = p.split('.').pop()?.toLowerCase() ?? '';
  switch (ext) {
    case 'm4a': case 'aac': return 'audio/aac';
    case 'mp3': return 'audio/mpeg';
    case 'flac': return 'audio/flac';
    case 'aiff': case 'aif': return 'audio/aiff';
    case 'wav': return 'audio/wav';
    default: return 'application/octet-stream';
  }
}
