import { useCallback, useRef, useSyncExternalStore } from "react";

/**
 * Frame-accurate wrapper around one <video>. `pos` is the frame the UI shows.
 * During playback it comes from requestVideoFrameCallback mediaTime (the frame really on screen), not from currentTime.
 * Seeks go to the middle of a frame: (n + 0.5) / fps. Fast scrubbing keeps only the newest target.
 */
export class Player {
  el: HTMLVideoElement | null = null;
  fps = 30; frames = 1; pos = 0; shown = -1; playing = false;
  loop: [number, number] | null = null;
  private want: number | null = null; private queued: number | null = null; private rvfc = 0; private off: (() => void) | null = null;
  private subs = new Set<(f: number) => void>(); private playSubs = new Set<() => void>();

  on = (fn: (f: number) => void) => { this.subs.add(fn); return () => { this.subs.delete(fn); }; };
  onPlay = (fn: () => void) => { this.playSubs.add(fn); return () => { this.playSubs.delete(fn); }; };
  private emit(f: number) { if (f === this.pos) return; this.pos = f; for (const s of this.subs) s(f); }
  private clamp = (f: number) => Math.max(0, Math.min(this.frames - 1, Math.round(f)));

  attach(el: HTMLVideoElement | null) {
    const off = this.off; this.off = null; this.el = el; off?.(); if (!el) return;
    const state = () => { const p = !el.paused && !el.ended; if (p !== this.playing) { this.playing = p; this.playSubs.forEach((s) => s()); } };
    const seeked = () => { if (this.queued !== null) { const q = this.queued; this.queued = null; this.go(q); } else { const w = this.want; this.want = null; if (w !== null) this.emit(w); } };
    const meta = () => { this.want = null; this.queued = null; this.go(this.pos); };
    const tick = (_: number, m: VideoFrameCallbackMetadata) => {
      this.shown = this.clamp(m.mediaTime * this.fps);
      if (this.want === null) this.emit(this.shown);
      if (this.loop && this.playing && (this.shown >= this.loop[1] || this.shown < this.loop[0] - 2)) this.seek(this.loop[0]);
      this.rvfc = el.requestVideoFrameCallback(tick);
    };
    el.addEventListener("play", state); el.addEventListener("pause", state); el.addEventListener("ended", state); el.addEventListener("seeked", seeked); el.addEventListener("loadedmetadata", meta);
    this.rvfc = el.requestVideoFrameCallback(tick);
    if (el.readyState >= 1) meta();
    this.off = () => { el.cancelVideoFrameCallback(this.rvfc); el.removeEventListener("play", state); el.removeEventListener("pause", state); el.removeEventListener("ended", state); el.removeEventListener("seeked", seeked); el.removeEventListener("loadedmetadata", meta); if (this.playing) { this.playing = false; this.playSubs.forEach((s) => s()); } };
  }
  private go(f: number) { const el = this.el; if (!el || el.readyState < 1) return; this.want = f; el.currentTime = (f + 0.5) / this.fps; }
  seek = (f: number) => { f = this.clamp(f); this.emit(f); if (this.el?.seeking) this.queued = f; else this.go(f); };
  play = () => { const el = this.el; if (!el) return; if (this.pos >= this.frames - 1) this.seek(this.loop?.[0] ?? 0); void el.play().catch(() => {}); };
  /** Pause on the exact frame that is on screen. */
  pause = () => { const el = this.el; if (!el) return this.pos; const was = !el.paused; el.pause(); if (was && this.want === null) { const f = this.shown >= 0 ? this.shown : this.pos; this.seek(f); } return this.pos; };
  toggle = () => { if (this.el?.paused === false) this.pause(); else this.play(); };
}

/** Re-renders only when the selected (primitive) value changes, not on each frame. */
export function useFrame<T extends string | number | boolean | null>(p: Player, pick: (f: number) => T): T {
  const ref = useRef(pick); ref.current = pick;
  return useSyncExternalStore(p.on, useCallback(() => ref.current(p.pos), [p]));
}
export const usePlaying = (p: Player) => useSyncExternalStore(p.onPlay, () => p.playing);
