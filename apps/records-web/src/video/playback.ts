export interface Playback {
  time: number;
  play: boolean;
  speed: number;
  muted: boolean;
  volume: number;
}

// Playback after loading may require another user gesture on mobile.
export function play(player: HTMLMediaElement, blocked?: () => void) {
  void player.play().catch((error: unknown) => {
    if (error instanceof DOMException && error.name === "NotAllowedError") blocked?.();
    // Media failures use the error event. The play control stays available.
  });
}

export function setSound(player: HTMLMediaElement, volume: number, muted: boolean) {
  player.muted = muted;
  player.volume = Math.min(1, Math.max(0, volume));
}

export function setCaptions(player: HTMLVideoElement, mode: TextTrackMode) {
  if (player.textTracks[0]) player.textTracks[0].mode = mode;
}

export function resumePlayback(player: HTMLMediaElement, state: Playback) {
  setSound(player, state.volume, state.muted);
  player.defaultPlaybackRate = player.playbackRate = state.speed;
  if (state.time) {
    player.preload = "auto";
    player.currentTime = state.time;
  }
  if (state.play) play(player);
}
