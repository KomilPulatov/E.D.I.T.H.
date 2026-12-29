// Pure language-pair policy, independent of the DOM. The server owns the language list.
export const DEFAULT_PAIR = ["en", "uz"];
export function validPair(pair, languages) {
  return Array.isArray(pair) && pair.length === 2 && pair[0] !== pair[1] &&
    pair.every(code => typeof code === "string" && Object.hasOwn(languages, code));
}
export function choosePair(pair, side, code) {
  // Picking the language already on the other side swaps the two.
  if (pair[1 - side] === code) return [pair[1], pair[0]];
  return side === 0 ? [code, pair[1]] : [pair[0], code];
}
export function modeMessage(purpose, pair) {
  return purpose === "translate" ? {type: "mode", mode: "translate", languages: [...pair]} : {type: "mode", mode: "assistant"};
}
