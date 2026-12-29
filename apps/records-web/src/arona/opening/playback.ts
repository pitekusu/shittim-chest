export interface Playback {
  time: number;
  play: boolean;
  speed: number;
  muted: boolean;
  volume: number;
}

// Playback after loading may require another user gesture on mobile.
export function play(player: HTMLMediaElement) {
  void player.play().catch(() => {
    // Media failures use the error event. The play control stays available.
  });
}

export function resumePlayback(player: HTMLMediaElement, state: Playback) {
  player.muted = state.muted;
  player.volume = state.volume;
  player.defaultPlaybackRate = player.playbackRate = state.speed;
  if (state.time) {
    player.preload = "auto";
    player.currentTime = state.time;
  }
  if (state.play) play(player);
}
