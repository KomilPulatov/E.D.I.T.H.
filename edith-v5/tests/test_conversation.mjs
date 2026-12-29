import assert from "node:assert/strict";
import { isEndingPhrase } from "../static/conversation.mjs";
for (const text of ["Got it", " got it.", "I got it!", "Thank you", "Okay, thank you so much, Edith.", "Got it, thanks", "Thanks a lot",
  "That's all, thank you", "No, thank you.", "Rahmat", "Katta rahmat!", "Спасибо большое.", "Понятно, спасибо", "OK bye"]) assert.equal(isEndingPhrase(text), true, text);
for (const text of ["", "...", "Okay", "Great", "How do I say thank you in Uzbek?", "Say thank you", "Thank you, and what is this?", "I haven't got it yet",
  "Did you get it", "Who got it?", "What does got it mean", "Thanksgiving", "ok ".repeat(5000)]) assert.equal(isEndingPhrase(text), false, text.slice(0, 40));
console.log("Conversation ending tests passed.");
