// Decides which camera frames are worth saving, from tiny grayscale copies.
export const SIZE = 16;
export const MIN_GAP_MS = 10000, MOVING_WAIT_MS = 10000, REFRESH_MS = 60000;
const CELL_CHANGE = 18, CHANGED_CELLS = 4, STEADY_CELLS = 64;
export function brightness(rgba) {
  // Relative to the average, so the camera adjusting its exposure is not a new scene.
  const out = new Float32Array(rgba.length / 4); let sum = 0;
  for (let i = 0; i < out.length; i++) { out[i] = .3*rgba[i*4] + .59*rgba[i*4+1] + .11*rgba[i*4+2]; sum += out[i]; }
  return out.map(v => v - sum / out.length);
}
export function changedCells(a, b) {
  let n = 0; for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > CELL_CHANGE) n++;
  return n;
}
export class PhotoPicker {
  constructor() { this.reset(); }
  reset() { this.previous = this.kept = this.since = this.pending = null; }
  wants(view, now) {
    const steady = this.previous && changedCells(view, this.previous) < STEADY_CELLS;
    this.previous = view; this.since ??= now - MIN_GAP_MS;
    const waited = now - this.since;
    if (waited < MIN_GAP_MS) return false;
    // An unchanged view is still saved once a minute: something small may have moved.
    if (this.kept && changedCells(view, this.kept) < CHANGED_CELLS && waited < REFRESH_MS) { this.pending = null; return false; }
    // Prefer a moment when the camera is held still, but do not wait forever.
    this.pending ??= now;
    if (!steady && now - this.pending < MOVING_WAIT_MS) return false;
    this.kept = view; this.since = now; this.pending = null;
    return true;
  }
}
