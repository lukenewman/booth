<script lang="ts">
  import { onMount } from 'svelte';
  import { player } from '$lib/stores/player.svelte';

  let audio: HTMLAudioElement;
  // Plain (non-reactive) var so writes don't re-trigger the $effect.
  // Keyed by URL, not track: two copies of one track can be played one after the other.
  let loadedSrc: string | null = null;

  onMount(() => {
    player._bindAudio(audio);
    return () => player._bindAudio(null);
  });

  $effect(() => {
    const np = player.nowPlaying;
    const shouldPlay = player.isPlaying;

    if (!np) {
      audio.pause();
      audio.removeAttribute('src');
      loadedSrc = null;
      return;
    }

    const src = np.streamUrl ?? `/api/stream/${np.trackId}`;
    if (src !== loadedSrc) {
      loadedSrc = src;
      audio.src = src;
      audio.currentTime = 0;
      audio.preservesPitch = false;
      audio.defaultPlaybackRate = player.playbackRate;
      audio.playbackRate = player.playbackRate;
      if (shouldPlay) {
        audio.play().catch((e: unknown) => player._setError(String(e)));
      }
    } else {
      if (shouldPlay && audio.paused) {
        audio.play().catch(() => {});
      } else if (!shouldPlay && !audio.paused) {
        audio.pause();
      }
    }
  });

  /**
   * Drive the element's rate from the pitch fader.
   *
   * `preservesPitch = false` is the whole point: the default is to time-stretch,
   * holding pitch constant while tempo moves, which is the opposite of what a
   * turntable does. Turning it off makes the fader drag pitch along with speed.
   *
   * `defaultPlaybackRate` is set alongside `playbackRate` because the former is
   * what a freshly-loaded source adopts -- without it the first moments of each
   * new track play back at 1.0 before this effect catches up.
   */
  $effect(() => {
    const rate = player.playbackRate;
    // Read so the effect re-runs on track change, not only on fader movement.
    void player.nowPlaying?.trackId;
    if (!audio) return;
    audio.preservesPitch = false;
    audio.defaultPlaybackRate = rate;
    audio.playbackRate = rate;
  });

  /**
   * Mirror now-playing into the OS media session, so the lock screen, AirPods,
   * and Now Playing widget show the track and drive transport. Without this a
   * phone shows "booth" and a dead pause button.
   */
  $effect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const np = player.nowPlaying;
    if (!np) {
      navigator.mediaSession.metadata = null;
      navigator.mediaSession.playbackState = 'none';
      return;
    }
    navigator.mediaSession.metadata = new MediaMetadata({
      title: np.title,
      artist: np.artist,
      artwork: np.thumbUrl ? [{ src: np.thumbUrl, sizes: '512x512' }] : [],
    });
    navigator.mediaSession.playbackState = player.isPlaying ? 'playing' : 'paused';
  });

  /**
   * Registered once, not per-track: these delegate to the store, which already
   * knows the queue. Re-registering on every track change would churn handlers
   * the OS is holding.
   */
  $effect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const actions = ['play', 'pause', 'nexttrack', 'previoustrack'] as const;
    ms.setActionHandler('play', () => player.resume());
    ms.setActionHandler('pause', () => player.pause());
    ms.setActionHandler('nexttrack', () => void player.next());
    ms.setActionHandler('previoustrack', () => void player.prev());
    return () => {
      for (const a of actions) ms.setActionHandler(a, null);
    };
  });
</script>

<!-- svelte-ignore a11y_media_has_caption -->
<audio
  bind:this={audio}
  ontimeupdate={() => player._setCurrentTime(audio.currentTime)}
  ondurationchange={() => player._setDuration(isNaN(audio.duration) ? 0 : audio.duration)}
  onplay={() => player._setIsPlaying(true)}
  onpause={() => { if (!audio.seeking) player._setIsPlaying(false); }}
  onseeked={() => player._onSeeked()}
  onerror={() => player._setError('Could not load audio')}
  onended={() => player.next()}
></audio>
