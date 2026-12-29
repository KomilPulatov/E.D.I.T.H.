// Pure policy, independent of browser media or provider implementation.
export const ECHO_TAIL_MS = 220;
export function isOutputBusy({responding, queued, now, holdUntil}) {
  return Boolean(responding || queued > 0 || now < holdUntil);
}
export function audioFrame(buffer, state) {
  if (!state.listening || !state.connected) return null;
  // Send digital silence rather than echo or private utterances during playback.
  if (isOutputBusy(state)) return new ArrayBuffer(buffer.byteLength);
  return buffer;
}
export function voiceStatus(state) {
  if (!state.connected) return "Offline";
  if (isOutputBusy(state)) return "Speaking";
  return state.listening ? "Listening" : "Ready";
}
