// Decides whether something the user said ends a "Hey EDITH" conversation.
// The whole utterance must be a sign-off, so "how do I say thank you in Uzbek"
// and "thank you, and what is this?" keep the conversation going.
const ENDINGS = ["got it", "thank you", "thanks", "thats all", "that is all", "goodbye", "good bye", "bye",
  "rahmat", "raxmat", "tushundim", "рахмат", "тушундим", "спасибо", "понятно", "понял", "поняла"];
const FILLERS = ["ok", "okay", "alright", "all right", "great", "perfect", "cool", "good", "nice", "oh", "yes", "yeah", "no",
  "i", "so much", "very much", "a lot", "for your help", "for the help", "for now", "edith", "edit",
  "katta", "sizga", "большое", "да", "нет", "ок", "хорошо", "всё", "все", "эдит"];
const SIGN_OFF = new RegExp("^(?:(?:" + [...ENDINGS, ...FILLERS].join("|") + ")(?: |$))+$", "u");
const HAS_ENDING = new RegExp("(?:^| )(?:" + ENDINGS.join("|") + ")(?: |$)", "u");
export function isEndingPhrase(text) {
  const words = String(text).toLowerCase().replace(/['’ʼ`]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return words.length > 0 && words.length <= 80 && HAS_ENDING.test(words) && SIGN_OFF.test(words);
}
