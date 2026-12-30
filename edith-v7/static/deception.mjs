// Pure lie-check logic: which cues count, how much, and in which direction. No DOM, camera or network.
//
// d is the published average difference between lies and truths, in standard deviations, from
// DePaulo et al. (2003), "Cues to deception", Psychological Bulletin 129(1), 74-118.
// Positive: more of it when lying. Near zero: popular belief, but no real difference, so it is shown and barely counts.
// floor is the smallest spread assumed for one person, so a very steady baseline does not make tiny changes look big.
export const CUES = {
  chin: {name: "Chin raise", group: "face", d: .25, floor: .03},
  lips: {name: "Pressed lips", group: "face", d: .16, floor: .03},
  blink: {name: "Blinking", group: "face", d: .07, floor: 10},
  gaze: {name: "Looking away", group: "face", d: .01, floor: .15},
  smile: {name: "Smiling", group: "face", d: 0, floor: .1},
  pitch: {name: "Voice pitch", group: "voice", d: .21, floor: .8},
  gaps: {name: "Admits not remembering", group: "words", d: -.42, floor: 2},
  details: {name: "Details", group: "words", d: -.30, floor: 2},
  uncertain: {name: "Sounding unsure", group: "words", d: .30, floor: 2},
  corrections: {name: "Corrects themselves", group: "words", d: -.29, floor: 2},
  logic: {name: "Makes sense", group: "words", d: -.25, floor: 2},
  negative: {name: "Complaints, negativity", group: "words", d: .21, floor: 2},
  repeats: {name: "Repeated words", group: "words", d: .21, floor: 2},
};
// Cues overlap and carry over badly to new people, so their sum is halved. That keeps the assumed accuracy near
// the 57-59% that audio-visual models reach on people they were not trained on (Guo et al., arXiv 2405.06995).
// From SLIGHT to LEAN the result is shown as slight: honest answers often land there too.
const TRUST = .5, MAX_Z = 2, SLIGHT = .1, LEAN = .28, LIMIT = .62, ENOUGH = .3;
// A baseline needs enough real speech for face and voice, and enough words to compare later words with.
// If the words cannot be checked, or stay few, NO_WORDS_MS of speech is enough to go on.
export const BASELINE_CHUNKS = 5, BASELINE_MS = 15000, BASELINE_WORDS = 60, NO_WORDS_MS = 45000, MIN_WORDS = 8;
export const MIN_ANSWER_MS = 1000, MAX_ANSWER_MS = 30000, MAX_BASELINE_CHUNK_MS = 6000;
const mean = list => list.reduce((a, b) => a + b, 0) / list.length;

export class Baseline {
  constructor() { this.values = {}; this.chunks = 0; this.ms = 0; this.words = 0; this.failed = false; }
  add(features, ms) { this.chunks++; this.ms += ms; this.addValues(features); }
  addValues(features) {
    for (const key of Object.keys(CUES)) if (Number.isFinite(features?.[key])) (this.values[key] ??= []).push(features[key]);
  }
  get ready() { return this.progress() >= 1; }
  // ms is speech still going on, not added yet.
  progress(ms = 0) {
    const total = this.ms + ms, words = this.failed ? 1 : Math.max(this.words / BASELINE_WORDS, total / NO_WORDS_MS);
    return Math.min(1, (this.chunks + (ms > 0)) / BASELINE_CHUNKS, total / BASELINE_MS, words);
  }
  // How far a value is from this person's normal, in standard deviations, or null if either is unknown.
  z(key, value) {
    const seen = this.values[key];
    if (!seen || !Number.isFinite(value) || (CUES[key].group !== "words" && seen.length < 3)) return null;
    const m = mean(seen), sd = seen.length > 2 ? Math.sqrt(seen.reduce((a, v) => a + (v - m) ** 2, 0) / (seen.length - 1)) : 0;
    return Math.max(-MAX_Z, Math.min(MAX_Z, (value - m) / Math.max(CUES[key].floor, sd)));
  }
}
// Compare one answer with the baseline. lean: "lie", "truth", "unclear" or "unknown" (too little to go on).
export function judge(features, baseline) {
  const cues = [];
  for (const [key, cue] of Object.entries(CUES)) {
    const z = baseline.z(key, features[key]);
    if (z !== null) cues.push({key, name: cue.name, group: cue.group, z, push: TRUST * cue.d * z});
  }
  const evidence = cues.reduce((sum, c) => sum + Math.abs(CUES[c.key].d), 0);
  const total = cues.reduce((sum, c) => sum + c.push, 0);
  const lean = evidence < ENOUGH ? "unknown" : total >= SLIGHT ? "lie" : total <= -SLIGHT ? "truth" : "unclear";
  cues.sort((a, b) => Math.abs(b.push) - Math.abs(a.push));
  return {lean, slight: Math.abs(total) < LEAN, total, meter: evidence < ENOUGH ? 0 : Math.max(-1, Math.min(1, total / LIMIT)), cues, groups: [...new Set(cues.map(c => c.group))]};
}

// Finds when the filmed person speaks: sound while their mouth moves. Someone off camera moves no filmed mouth.
export class AnswerTracker {
  constructor() { this.reset(); }
  reset() { this.active = false; this.on = 0; this.started = this.last = this.spoken = 0; }
  push(now, speaking, maxMs = MAX_ANSWER_MS, step = 20) {
    if (!this.active) {
      this.on = speaking ? this.on + step : Math.max(0, this.on - step);
      if (this.on < 300) return null;
      this.active = true; this.started = now - 300; this.last = now; this.spoken = 300; return {type: "start"};
    }
    if (speaking) { this.last = now; this.spoken += step; }
    if (now - this.last <= 1600 && now - this.started < maxMs) return null;
    const ms = this.last - this.started, span = now - this.started, spoken = this.spoken; // spoken leaves out pauses
    this.reset();
    return {type: "end", ms, span, spoken, short: ms < MIN_ANSWER_MS};
  }
}
export class MouthMotion {
  constructor() { this.seen = []; }
  push(now, jaw) { this.seen.push([now, jaw]); this.seen = this.seen.filter(([t]) => now - t <= 1000); }
  moving(now) {
    const jaws = this.seen.filter(([t]) => now - t <= 1000).map(([, jaw]) => jaw);
    return jaws.length >= 3 && Math.max(...jaws) - Math.min(...jaws) > .03; // Works down to 3 camera frames a second.
  }
}
// Speech is well above the quietest sound of the last few seconds.
export class Loudness {
  constructor() { this.noise = .01; }
  push(samples) {
    let sum = 0; for (const s of samples) sum += s * s;
    const rms = Math.sqrt(sum / samples.length);
    this.noise = rms < this.noise ? this.noise * .9 + rms * .1 : Math.min(.05, this.noise * 1.002);
    this.rms = rms;
    return rms > Math.max(.0008, this.noise * 2.5); // An iPhone at arm's length can be very quiet.
  }
}
// Fundamental frequency of 40 ms of 16 kHz audio in Hz, or 0 when unvoiced.
export function pitch(samples) {
  const n = samples.length >> 1, x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = (samples[2 * i] + samples[2 * i + 1]) / 2;
  const LOW = 20, HIGH = 114, size = n - HIGH - 1; // 8 kHz lags for 400 to 70 Hz
  if (size < 100) return 0;
  let e0 = 0; for (let i = 0; i < size; i++) e0 += x[i] * x[i];
  if (e0 / size < 1e-7) return 0;
  const r = new Float32Array(HIGH + 2); let best = 0;
  for (let lag = LOW - 1; lag <= HIGH + 1; lag++) {
    let dot = 0, e1 = 0;
    for (let i = 0; i < size; i++) { dot += x[i] * x[i + lag]; e1 += x[i + lag] * x[i + lag]; }
    r[lag] = dot / Math.sqrt(e0 * e1 + 1e-12);
    if (lag >= LOW && lag <= HIGH && r[lag] > best) best = r[lag];
  }
  if (best < .7) return 0;
  // The first peak nearly as high as the best avoids reporting half the real pitch.
  for (let lag = LOW; lag <= HIGH; lag++) {
    if (r[lag] >= .9 * best && r[lag] >= r[lag - 1] && r[lag] >= r[lag + 1]) {
      const curve = r[lag - 1] - 2 * r[lag] + r[lag + 1];
      return 8000 / (lag + (curve ? (r[lag - 1] - r[lag + 1]) / (2 * curve) : 0));
    }
  }
  return 0;
}
// Averages what was measured during one answer. Values stay undefined when there was too little to measure.
export class Measurements {
  constructor() { this.faces = []; this.tones = []; this.blinks = 0; this.shut = false; }
  addFace(now, face) {
    this.faces.push({now, ...face});
    if (!this.shut && face.blink > .5) { this.shut = true; this.blinks++; } else if (this.shut && face.blink < .3) this.shut = false;
  }
  addPitch(hz) { if (hz) this.tones.push(12 * Math.log2(hz / 100)); }
  result() {
    const out = {}, count = this.faces.length;
    if (count >= 8) {
      for (const key of ["chin", "lips", "gaze", "smile"]) out[key] = mean(this.faces.map(f => f[key]));
      const minutes = (this.faces[count - 1].now - this.faces[0].now) / 60000;
      if (minutes >= .05) out.blink = this.blinks / minutes;
    }
    if (this.tones.length >= 15) out.pitch = [...this.tones].sort((a, b) => a - b)[this.tones.length >> 1];
    return out;
  }
}
// Averages of every facial movement the tracker knows, saved so later analysis can look for better cues.
export function averageFace(faces) {
  const out = {};
  for (const key of Object.keys(faces[0]?.all || {})) out[key] = Math.round(mean(faces.map(f => f.all[key] || 0)) * 10000) / 10000;
  return out;
}
// Turns one face tracker result into the few values used here, or null if no face is seen well enough.
// smallest is the narrowest usable face, as a share of the picture. A sharper camera can go lower.
export function readFace(result, smallest = .08) {
  const points = result?.faceLandmarks?.[0], shapes = result?.faceBlendshapes?.[0]?.categories;
  if (!points || !shapes) return null;
  const left = points[234].x, right = points[454].x, width = right - left;
  if (Math.abs(width) < smallest) return {problem: "far"};
  const turn = (points[1].x - left) / width; // .5 when facing the camera
  if (turn < .25 || turn > .75) return {problem: "turned"};
  const s = Object.fromEntries(shapes.map(c => [c.categoryName, c.score]));
  const pair = name => ((s[name + "Left"] || 0) + (s[name + "Right"] || 0)) / 2;
  return {all: s, jaw: s.jawOpen || 0, chin: s.mouthShrugLower || 0, lips: pair("mouthPress"), blink: pair("eyeBlink"), smile: pair("mouthSmile"),
    gaze: Math.max(pair("eyeLookUp"), pair("eyeLookDown"), ((s.eyeLookOutLeft || 0) + (s.eyeLookInRight || 0)) / 2, ((s.eyeLookInLeft || 0) + (s.eyeLookOutRight || 0)) / 2) > .5 ? 1 : 0};
}
