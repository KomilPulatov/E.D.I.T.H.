import {Segmenter, validateTemplates, consistentSamples, match, shouldForwardWake} from "./wake-word.mjs?v=7";
import { ECHO_TAIL_MS, audioFrame, isOutputBusy, voiceStatus } from "./voice-policy.mjs?v=3";
import { DEFAULT_PAIR, choosePair, modeMessage, validPair } from "./translation.mjs?v=4";
import { isEndingPhrase } from "./conversation.mjs?v=8";
import { mergeGrounding, readGrounding } from "./sources.mjs?v=10";
import { PhotoPicker, SIZE, brightness } from "./memory.mjs?v=11";
import { createLieCheck, loadFaceTracker } from "./lie-check.mjs?v=19";
const $ = id => document.getElementById(id);
let ws, audio, worklet, micStream, micSource, silentGain, cameraStream, frameTimer, timer;
let connected = false, listening = false, startingMic = false, cameraStarting = false;
let generation = 0;
let voiceMode = "manual", responding = false, holdUntil = 0, tailTimer;
let pendingResponse = false;
let wakePhase = "idle", wakeTemplates = [], training = [], takes = [], wakeHint = "", levelTick = 0;
// aiWanted: we asked the server for a Gemini session. aiLive: it is open. outbox: said while it was opening.
let aiWanted = false, aiLive = false, outbox = [];
let heard = "", heardAt = 0, endTimer, idleTimer, cameraPrimed = false;
const IDLE_LIMIT_MS = 120000;
const phraseStore = "edith-wake-template-v2"; // v1 features are not comparable
let wakeDetector = new Segmenter();
const pairStore = "edith-translation-pair-v1";
let purpose = "assistant", languages = {}, languagePair = DEFAULT_PAIR;
try { localStorage.removeItem("edith-wake-template-v1"); const saved = JSON.parse(localStorage.getItem(phraseStore)||"null"); if(validateTemplates(saved)) wakeTemplates=saved; } catch {}
let nextPlay = 0, playing = new Set(), userLine, assistantLine, frameLast = 0;
let remembering = false, memoryOldest = null, wakeLock = null;
const picker = new PhotoPicker();
let frontCamera = false, glassesOffered = false, useGlasses = false;
let savedTests = null;
const lies = createLieCheck({$, video: $("camera"), send, encode});
// Search sources belong to an answer, but can arrive before its text or after its turn ends.
let answeredLine, waitingGrounding = null;
const groundings = new WeakMap();
const notice = text => { $("notice").textContent = text; };
const status = text => { $("status").textContent = text; $("status").dataset.online = String(connected); };
function voiceState() {
  return {connected, listening, responding, queued:playing.size, now:performance.now(), holdUntil};
}
function refreshVoice() {
  if (connected) {
    if(wakePhase==="enroll") status("Training");
    else if(wakePhase==="standby") status("Standby");
    else if(aiWanted && !aiLive) status("Connecting");
    else status(pendingResponse && !isOutputBusy(voiceState()) ? "Thinking" : voiceStatus(voiceState()));
  }
  const muted = listening && isOutputBusy(voiceState());
  const local = listening && !shouldForwardWake(voiceMode,wakePhase);
  const label = listening && purpose === "truth" ? "Microphone live · answers sent to Gemini" : listening ? (local ? "Microphone live · processed locally only" : muted ? "Microphone muted during reply" : "Microphone live · audio sent to Gemini") : "Microphone off";
  if ($("micState").textContent !== label) $("micState").textContent = label;
  $("micState").dataset.active = String(listening && !muted);
  $("question").disabled = $("textForm").querySelector("button").disabled = listening || !aiWanted;
}
function refreshMode() {
  $("manualMode").setAttribute("aria-pressed", String(voiceMode === "manual"));
  $("autoMode").setAttribute("aria-pressed", String(voiceMode === "auto"));
  $("wakeMode").setAttribute("aria-pressed", String(voiceMode === "wake"));
  $("manualMode").disabled = $("autoMode").disabled = $("wakeMode").disabled = listening || startingMic;
  const translating = purpose === "translate", checking = purpose === "truth", locked = listening || startingMic || cameraStarting;
  $("assistantPurpose").setAttribute("aria-pressed", String(purpose === "assistant"));
  $("truthPurpose").setAttribute("aria-pressed", String(checking)); $("truthPurpose").disabled = locked;
  $("liePanel").hidden = !checking; $("voiceModes").hidden = $("textForm").hidden = checking;
  $("remember").disabled = checking; $("saveTest").disabled = locked; $("clearTests").disabled = locked || !savedTests?.answers; $("flipCamera").disabled = cameraStarting; $("flipCamera").textContent = frontCamera ? "Use back camera" : "Use front camera"; $("flipCamera").hidden = useGlasses;
  $("glassesCamera").hidden = !glassesOffered; $("glassesCamera").disabled = locked; $("glassesCamera").setAttribute("aria-pressed", String(useGlasses)); $("glassesCamera").textContent = useGlasses ? "Glasses camera: on" : "Use glasses camera";
  $("translatePurpose").setAttribute("aria-pressed", String(translating));
  $("assistantPurpose").disabled = $("translatePurpose").disabled = $("languageA").disabled = $("languageB").disabled = locked;
  $("translateSetup").hidden = !translating;
  $("wakeMode").disabled ||= translating;
  $("languageA").value = languagePair[0]; $("languageB").value = languagePair[1];
  $("question").placeholder = translating ? "Or type something to translate" : "Or type a question";
  $("wakeSetup").hidden = voiceMode !== "wake";
  $("enrolled").textContent = wakePhase==="enroll" ? training.length+"/3" : wakeTemplates.length===3 ? "Trained" : "Not trained";
  $("trainWake").disabled = $("forgetWake").disabled = listening || startingMic;
  $("forgetWake").disabled ||= !wakeTemplates.length;
  if(voiceMode==="wake"){
    $("talkLabel").textContent = wakePhase==="enroll" ? "Cancel training" : wakePhase==="active" ? "End conversation" : listening ? "Stop waiting" : "Wait for “Hey EDITH”";
    $("wakeHelp").textContent = wakePhase==="enroll" ? "Say “Hey EDITH” once, then pause until the sample is accepted." : wakePhase==="standby" ? "Waiting. Say “Hey EDITH” to turn on the camera and AI." : wakePhase==="active" ? "Talk freely. Say “got it” or “thank you” when you are done." : wakeTemplates.length===3 ? "Your phrase is trained. The camera and AI stay off until you say it." : "Say “Hey EDITH” three times, pausing between samples. Phrase features stay on this phone.";
  } else {
    $("talkLabel").textContent = listening ? (voiceMode === "auto" ? "Stop microphone" : "Tap to finish") : (voiceMode === "auto" ? "Start hands-free" : "Tap to speak");
  }
  if(checking) $("talkLabel").textContent = startingMic ? "Starting…" : listening ? "Stop lie check" : "Start lie check";
  if(wakeHint && (wakePhase==="enroll"||wakePhase==="standby")) $("wakeHelp").textContent = wakeHint;
  $("wakeMeter").hidden = !(wakePhase==="enroll"||wakePhase==="standby");
  const asleep = !shouldForwardWake(voiceMode,wakePhase);
  $("cameraButton").disabled = cameraStarting || translating || (asleep && !cameraStream);
  $("placeholder").querySelector("p").textContent = asleep ? "Camera turns on with “Hey EDITH”" : "Camera is off";
  $("remember").setAttribute("aria-pressed", String(remembering));
  $("remember").textContent = remembering ? "Stop remembering" : "Start remembering";
  $("rememberState").textContent = !remembering ? "Remembering is off. No photos are saved." : cameraStream ? "Saving photos of what the camera sees." : "Remembering is on. Photos are saved while the camera is on.";
  if (cameraStream) $("vision").textContent = remembering ? (aiLive ? "● SAVING PHOTOS" : "● SAVING PHOTOS · AI OFF") : "LIVE VISION · 1 FPS";
  $("vision").dataset.saving = String(Boolean(remembering && cameraStream && !checking));
  if (checking && cameraStream) $("vision").textContent = lies.saving ? "● SAVING TEST" : "FACE TRACKING · ON PHONE";
  if (checking && useGlasses && listening) $("vision").textContent = lies.saving ? "● SAVING TEST · GLASSES" : "GLASSES · FACE TRACKING ON PC";
  else if (!cameraStream) $("vision").textContent = "VISION OFF";
  refreshVoice();
}
function setVoiceMode(mode) {
  if (listening || startingMic) return;
  voiceMode = mode;
  if (mode === "wake") { stopCamera(); stopAI(); } else startAI();
  refreshMode();
}
function applyPurpose(next, pair = languagePair) {
  if (!connected || listening || startingMic || cameraStarting || !validPair(pair, languages)) { refreshMode(); return; }
  if (aiLive && !send(modeMessage(next, pair))) return;
  const wasChecking = purpose === "truth";
  if (wasChecking && useGlasses) { useGlasses = false; $("glassesState").textContent = ""; send({type:"truth_glasses",on:false}); }
  purpose = next; languagePair = pair;
  // Drop any reply still playing from the previous mode.
  stopPlayback(); responding = pendingResponse = false; userLine = assistantLine = null;
  if (purpose === "translate") {
    stopCamera(); if (voiceMode === "wake") voiceMode = "manual";
    startAI(); // Sends the translation instruction itself if the session is still opening.
    try { localStorage.setItem(pairStore, JSON.stringify(pair)); } catch {}
  } else if (purpose === "truth") {
    // Measured on the phone, so the live AI session is not needed.
    stopCamera(); stopAI(); voiceMode = "manual";
    $("lieState").textContent = "Tell the person what this does and get their OK first. Film their face from the front in good light, then tap Start. It first learns how they normally talk, from about 60 words of easy answers in English, Russian or Uzbek.";
  } else if (wasChecking) { stopCamera(); startAI(); }
  if (wasChecking) { frontCamera = false; lies.clear(); }
  notice(""); refreshMode();
}
function loadLanguages(list) {
  languages = list || {}; languagePair = DEFAULT_PAIR;
  try { const saved = JSON.parse(localStorage.getItem(pairStore)||"null"); if (validPair(saved, languages)) languagePair = saved; } catch {}
  for (const id of ["languageA", "languageB"]) $(id).replaceChildren(...Object.entries(languages).map(([code, name]) => new Option(name, code)));
}
$("assistantPurpose").onclick = () => { if (purpose !== "assistant") applyPurpose("assistant"); };
$("translatePurpose").onclick = () => { if (purpose !== "translate") applyPurpose("translate"); };
$("truthPurpose").onclick = () => { if (purpose !== "truth") applyPurpose("truth"); };
$("flipCamera").onclick = async () => { if (cameraStarting) return; const on = Boolean(cameraStream); frontCamera = !frontCamera; stopCamera(); if (on) await startCamera(); refreshMode(); };
$("languageA").onchange = e => applyPurpose("translate", choosePair(languagePair, 0, e.target.value));
$("languageB").onchange = e => applyPurpose("translate", choosePair(languagePair, 1, e.target.value));
$("manualMode").onclick = () => setVoiceMode("manual");
$("autoMode").onclick = () => setVoiceMode("auto");
$("wakeMode").onclick = () => setVoiceMode("wake");
$("trainWake").onclick = () => startMicrophone("enroll");
$("forgetWake").onclick = () => { wakeTemplates=[]; try{localStorage.removeItem(phraseStore);}catch{} refreshMode(); notice("Wake phrase forgotten."); };
function acceptTraining(sample) {
  // Keep every recent take: three that agree finish training, so one bad take cannot block it.
  const before=training.length;
  takes=[...takes,sample].slice(-9); training=consistentSamples(takes);
  wakeHint=training.length>before ? "Got it: "+training.length+" of 3. Say “Hey EDITH” again." : "That one sounded different. Say “Hey EDITH” again the same way.";
  if(training.length===3){
    wakeTemplates=training.slice();
    try{localStorage.setItem(phraseStore,JSON.stringify(wakeTemplates));notice("Trained and saved on this browser.");}catch{notice("Trained for this tab only.");}
    // Go straight to waiting, so the next "Hey EDITH" already works.
    training=[];takes=[];wakeHint="";wakePhase="standby";wakeDetector.reset();
  }
  refreshMode();
}
function tone(from, to) {
  // A brief local interface tone. It is never uploaded.
  if (audio?.state !== "running") return;
  try {
    const osc=audio.createOscillator(),gain=audio.createGain(),now=audio.currentTime;
    osc.frequency.setValueAtTime(from,now);osc.frequency.linearRampToValueAtTime(to,now+.14);
    gain.gain.setValueAtTime(.05,now);gain.gain.exponentialRampToValueAtTime(.001,now+.18);
    osc.connect(gain);gain.connect(audio.destination);osc.start(now);osc.stop(now+.2);
  } catch {}
  holdUntil=performance.now()+350;
  clearTimeout(tailTimer);tailTimer=setTimeout(refreshVoice,365);
}
function activateWake() {
  if(wakePhase!=="standby")return;
  wakePhase="active";wakeHint="";heard="";pendingResponse=false;userLine=assistantLine=null;
  notice("");tone(620,880);armIdle();
  startAI();startCamera();refreshMode();
}
// With remembering on, a quiet or timed-out conversation drops only the AI and keeps the camera saving.
function keepWatching() { return remembering && Boolean(cameraStream); }
function endConversation(message, keepCamera = false) {
  if(wakePhase!=="active")return;
  wakePhase="standby";wakeHint="";heard="";
  clearTimeout(endTimer);clearTimeout(idleTimer);
  stopAI();if(!keepCamera)stopCamera();stopPlayback();responding=pendingResponse=false;userLine=assistantLine=null;
  wakeDetector.reset();tone(620,410);notice(message);refreshMode();
}
function listenForEnding(text) {
  if(wakePhase!=="active")return;
  // Transcripts arrive in pieces, sometimes after the turn: join close ones, then wait for a pause.
  const now=performance.now();if(now-heardAt>2500)heard="";
  heardAt=now;heard+=text;
  clearTimeout(endTimer);
  endTimer=setTimeout(()=>{if(isEndingPhrase(heard))endConversation("Conversation ended. Say “Hey EDITH” to start again.");},700);
}
function armIdle() {
  // Do not leave the camera and AI running if the ending phrase is forgotten or missed.
  clearTimeout(idleTimer);
  idleTimer=setTimeout(()=>{if(isOutputBusy(voiceState()))armIdle();else if(keepWatching())endConversation("AI off after two quiet minutes. Still saving photos. Say “Hey EDITH” to talk.",true);else endConversation("Ended after two quiet minutes. Say “Hey EDITH” to start again.");},IDLE_LIMIT_MS);
}
function showLevel(){
  // Log scale; the bar lights up when the detector counts the sound as speech.
  const pct=Math.max(0,Math.min(100,(20*Math.log10(wakeDetector.level+1e-5)+60)*2));
  $("wakeLevel").style.width=pct+"%";$("wakeMeter").dataset.heard=String(wakeDetector.level>wakeDetector.gate);
}
function handleMicFrame(buffer){
  if(!listening||!connected)return;
  if(purpose==="truth"){lies.hear(buffer);return;}
  if(!shouldForwardWake(voiceMode,wakePhase)){
    if(wakePhase==="standby"&&isOutputBusy(voiceState())){wakeDetector.reset();return;}
    const sample=wakeDetector.push(buffer);
    if(++levelTick%5===0)showLevel();
    if(!sample){
      if(wakeDetector.rejected&&wakePhase==="enroll"){wakeHint=wakeDetector.rejected==="short"?"Too short. Say the whole phrase: “Hey EDITH”.":"Too long. Say only “Hey EDITH”, then stay quiet for a second.";refreshMode();}
      return;
    }
    if(wakePhase==="enroll")acceptTraining(sample);
    else if(wakePhase==="standby"){
      const result=match(sample,wakeTemplates);
      if(result.accepted)activateWake();
      else {wakeHint=result.score<=result.limit*1.25?"Almost. Say “Hey EDITH” the way you trained it.":"Heard something, but not “Hey EDITH”.";refreshMode();}
    }
    return;
  }
  const out=audioFrame(buffer,voiceState());if(out)sendInput({type:"audio",data:encode(out)});
}
function send(event) {
  if (ws?.readyState !== WebSocket.OPEN) return false;
  // Prevent runaway backlog on a weak connection.
  if (ws.bufferedAmount > 500000) { notice("Network is too slow. Please reconnect."); ws.close(); return false; }
  ws.send(JSON.stringify(event)); return true;
}
function sendInput(event) {
  if (aiLive) return send(event);
  // Keep what is said while Gemini connects (8 s at most); a stale camera frame is useless.
  if (!aiWanted || event.type === "frame") return false;
  outbox.push(event); if (outbox.length > 400) outbox.shift();
  return true;
}
function startAI() {
  if (aiWanted || !send({type:"start"})) return;
  aiWanted = true; aiLive = false; outbox = []; answeredLine = waitingGrounding = null;
}
function stopAI() {
  if (aiWanted) send({type:"stop"});
  aiWanted = aiLive = false; outbox = []; clearInterval(timer); $("sessionTime").textContent = "AI OFF";
}
function onLive(limit) {
  if (!aiWanted) return;
  aiLive = true;
  if (purpose === "translate") send(modeMessage(purpose, languagePair));
  for (const event of outbox) send(event);
  outbox = []; clearInterval(timer);
  let seconds = limit || 600;
  const tick = () => { $("sessionTime").textContent = Math.floor(seconds/60) + ":" + String(seconds%60).padStart(2,"0"); if (seconds > 0) seconds--; };
  tick(); timer = setInterval(tick,1000);
  frameLast = -1000; frame(); refreshMode();
}
function encode(buffer) {
  let s = ""; for (const b of new Uint8Array(buffer)) s += String.fromCharCode(b); return btoa(s);
}
function addLine(role, text = "") {
  $("messages").querySelector(".empty")?.remove();
  const wrap = document.createElement("div"); wrap.className = "message";
  const name = document.createElement("strong"); name.textContent = role;
  const body = document.createElement("div"); body.textContent = text;
  wrap.append(name, body); $("messages").append(wrap); scroll(); return body;
}
function scroll() { $("messages").scrollTop = $("messages").scrollHeight; }
function transcript(role, text) {
  if (!text) return;
  if (role === "YOU") { userLine ??= addLine(role); userLine.textContent += text; }
  else {
    assistantLine ??= addLine(role); assistantLine.textContent += text; answeredLine = assistantLine;
    if (waitingGrounding) { showGrounding(assistantLine, waitingGrounding); waitingGrounding = null; }
  }
  scroll();
}
function onGrounding(meta) {
  const found = readGrounding(meta);
  if (!found.sources.length && !found.suggestions.length) return;
  const line = assistantLine || (!userLine && !pendingResponse && answeredLine);
  if (line) showGrounding(line, found);
  else waitingGrounding = waitingGrounding ? mergeGrounding(waitingGrounding, found) : found;
}
function showGrounding(line, found) {
  const all = groundings.has(line) ? mergeGrounding(groundings.get(line), found) : found;
  groundings.set(line, all);
  const box = document.createElement("div"); box.className = "sources";
  if (all.sources.length) {
    const label = document.createElement("small"); label.textContent = "Sources";
    const list = document.createElement("div"); list.className = "source-list";
    for (const {url, title} of all.sources) {
      const link = document.createElement("a"); link.href = url; link.textContent = title;
      link.target = "_blank"; link.rel = "noopener noreferrer"; list.append(link);
    }
    box.append(label, list);
  }
  // Google requires its search suggestions to be shown as supplied. The sandbox runs no scripts.
  for (const html of all.suggestions) {
    const view = document.createElement("iframe"); view.title = "Google Search suggestions";
    view.setAttribute("sandbox", "allow-same-origin allow-popups allow-popups-to-escape-sandbox");
    view.referrerPolicy = "no-referrer";
    view.onload = () => { try { view.style.height = Math.min(200, view.contentDocument.documentElement.scrollHeight) + "px"; } catch {} scroll(); };
    view.srcdoc = '<!doctype html><base target="_blank"><style>body{margin:0}</style>' + html;
    box.append(view);
  }
  line.parentElement.querySelector(".sources")?.remove();
  line.parentElement.append(box); scroll();
}
function stopPlayback() {
  for (const s of playing) { try { s.stop(); } catch {} }
  playing.clear(); nextPlay = 0; holdUntil = 0; clearTimeout(tailTimer);
}
function playPCM(data, mime) {
  if (!audio || audio.state !== "running") { notice("Audio is paused. Tap to speak to enable playback."); return; }
  const raw = atob(data), bytes = Uint8Array.from(raw, c => c.charCodeAt(0));
  const samples = Math.floor(bytes.byteLength / 2);
  if (!samples) return;
  const rate = Number(mime?.match(/rate=(\d+)/)?.[1] || 24000);
  if (rate < 8000 || rate > 48000) return;
  const view = new DataView(bytes.buffer), buf = audio.createBuffer(1, samples, rate);
  const channel = buf.getChannelData(0);
  for (let i = 0; i < samples; i++) channel[i] = view.getInt16(i * 2, true) / 32768;
  const source = audio.createBufferSource(); source.buffer = buf; source.connect(audio.destination);
  nextPlay = Math.max(audio.currentTime + .025, nextPlay);
  source.start(nextPlay); nextPlay += buf.duration; playing.add(source);
  source.onended = () => {
    if (!playing.delete(source)) return;
    if (!playing.size) {
      holdUntil = performance.now() + ECHO_TAIL_MS;
      clearTimeout(tailTimer); tailTimer = setTimeout(refreshVoice,ECHO_TAIL_MS+10);
    }
    refreshVoice();
  };
  refreshVoice();
}
function onContent(c) {
  if (c.interrupted) { stopPlayback(); responding = false; pendingResponse = false; }
  if (c.inputTranscription?.text) { transcript("YOU", c.inputTranscription.text); listenForEnding(c.inputTranscription.text); }
  if (wakePhase === "active") armIdle();
  if (c.outputTranscription?.text) { responding = true; pendingResponse = false; transcript(purpose === "translate" ? "TRANSLATION" : "EDITH", c.outputTranscription.text); }
  for (const part of c.modelTurn?.parts || []) {
    if (part.inlineData?.mimeType?.startsWith("audio/pcm")) { responding = true; pendingResponse = false; playPCM(part.inlineData.data, part.inlineData.mimeType); }
  }
  if (c.groundingMetadata) onGrounding(c.groundingMetadata);
  if (c.generationComplete || c.turnComplete) { responding = false; pendingResponse = false; }
  if (c.turnComplete) { userLine = assistantLine = null; heardAt = -Infinity; } // The next words are a new utterance.
  refreshVoice();
}
function cleanupMic(end = false) {
  if (lies.running) lies.stop();
  const wasListening = listening, forwarded = shouldForwardWake(voiceMode,wakePhase);
  listening = false; wakePhase="idle"; training=[]; takes=[]; wakeHint=""; clearTimeout(endTimer); clearTimeout(idleTimer); wakeDetector.reset();
  if (voiceMode === "wake") { stopAI(); stopCamera(); stopPlayback(); responding = pendingResponse = false; }
  if (worklet) { worklet.port.onmessage = null; worklet.disconnect(); }
  micSource?.disconnect(); silentGain?.disconnect(); micStream?.getTracks().forEach(t => t.stop());
  worklet = micSource = silentGain = micStream = null;
  $("talk").setAttribute("aria-pressed", "false");
  if (end && wasListening && forwarded && voiceMode !== "wake" && purpose !== "truth") {
    sendInput({type:"audio_end"});
    // Auto VAD may already have ended the turn; stopping the mic is not another request.
    pendingResponse = voiceMode === "manual" && !responding && !playing.size;
  }
  refreshMode();
}
function stopCamera() {
  wakeLock?.release().catch(()=>{}); wakeLock = null; picker.reset();
  clearInterval(frameTimer); frameTimer = null;
  cameraStream?.getTracks().forEach(t => t.stop()); cameraStream = null;
  $("camera").srcObject = null; $("camera").hidden = true; $("placeholder").hidden = false;
  $("cameraButton").textContent = "Enable camera"; $("camera").classList.remove("mirror"); $("vision").textContent = "VISION OFF";
}
function reset() {
  generation++; connected = false; responding = pendingResponse = false; cleanupMic(); stopCamera(); stopPlayback(); clearInterval(timer); aiWanted = aiLive = false; outbox = [];
  if (audio) { audio.close().catch(()=>{}); audio = null; }
  ws = null; remembering = false; memoryOldest = null; $("memoryPanel").hidden = true; $("memoryItems").replaceChildren(); $("session").hidden = true; $("login").hidden = false; $("connect").disabled = false;
  $("access").value = ""; startingMic = cameraStarting = false; $("talk").disabled = $("cameraButton").disabled = false; voiceMode = "manual"; purpose = "assistant"; refreshMode(); status("Offline");
}
$("connectForm").addEventListener("submit", async e => {
  e.preventDefault(); if (ws) return; notice(""); $("connect").disabled = true; status("Connecting"); const g = ++generation;
  try {
    if (!window.isSecureContext || !window.AudioContext) throw Error("Use HTTPS or localhost, with a recent Safari/Chrome browser.");
    audio = new AudioContext(); await audio.resume();
    if (g !== generation) return;
    const code = $("access").value; $("access").value = "";
    const socket = new WebSocket((location.protocol === "https:" ? "wss:" : "ws:") + "//" + location.host + "/live"); ws = socket;
    socket.onopen = () => { if (ws === socket) send({code}); };
    socket.onmessage = event => {
      if (ws !== socket) return;
      const msg = JSON.parse(event.data);
      if (msg.type === "ready") {
        connected = true; $("login").hidden = true; $("session").hidden = false; $("messages").replaceChildren(); userLine = assistantLine = null; loadLanguages(msg.languages); $("saveTest").checked = false; onSavedTests(msg.saved); glassesOffered = msg.glasses === true; useGlasses = false; startAI(); refreshMode();
      } else if (msg.type === "live") onLive(msg.limit);
      else if (msg.type === "ended") { if (voiceMode === "wake") endConversation(keepWatching() ? "The AI connection ended. Still saving photos. Say “Hey EDITH” to talk." : $("notice").textContent || "The AI connection ended.", keepWatching()); else if (aiWanted) socket.close(); }
      else if (msg.type === "content") { if (aiLive) onContent(msg.data); }
      else if (msg.type === "glasses_face") lies.hearFace(msg.face);
      else if (msg.type === "glasses_state") { if (useGlasses) $("glassesState").textContent = ["ready","live"].includes(msg.state) ? "Glasses " + (msg.state === "live" ? "live" : "connected") + (msg.battery === null ? "." : ", battery " + msg.battery + "%.") : msg.message; }
      else if (msg.type === "truth_saved") onSavedTests(msg);
      else if (msg.type === "truth_result") lies.onResult(msg);
      else if (msg.type.startsWith("memory_")) onMemory(msg);
      else if (msg.type === "notice" || msg.type === "error") notice(msg.message);
    };
    socket.onerror = () => { if (ws === socket) notice("Connection failed. Check that the EDITH server is running."); };
    socket.onclose = () => { if (ws === socket) reset(); };
  } catch(e) { notice(e.message); reset(); }
});
$("disconnect").onclick = () => { ws?.close(); reset(); notice("Session ended."); };
$("clear").onclick = () => { $("messages").replaceChildren(); userLine = assistantLine = answeredLine = waitingGrounding = null; };
$("talk").onclick = () => {
  if (!connected || startingMic)return;
  if(wakePhase==="active"){endConversation("Conversation ended.");return;}
  if(purpose==="truth" && !listening)return startLieCheck();
  if(listening){cleanupMic(true);if(purpose==="truth"){stopCamera();refreshMode();}return;}
  if(voiceMode==="wake" && !validateTemplates(wakeTemplates)){notice("Train the wake phrase first.");return;}
  return startMicrophone(voiceMode==="wake"?"standby":"normal");
};
function onSavedTests(saved) {
  // A server from before this feature sends no counts, so there is nothing to offer.
  savedTests = saved || null; $("saveTests").hidden = !saved;
  if (saved) $("savedState").textContent = saved.answers ? "Saved so far: " + saved.answers + (saved.answers === 1 ? " answer, " : " answers, ") + saved.labelled + " marked true or lie." : "Nothing saved yet.";
  $("clearTests").disabled = listening || !saved?.answers;
}
$("clearTests").onclick = () => { if (confirm("Delete every saved lie check, including the audio? This cannot be undone.")) { lies.forgetSaved(); send({type:"truth_clear"}); } };
$("glassesCamera").onclick = () => {
  if (listening || startingMic || cameraStarting) return;
  useGlasses = !useGlasses; stopCamera(); send({type:"truth_glasses",on:useGlasses}); $("glassesState").textContent = useGlasses ? "Connecting to the glasses…" : ""; refreshMode();
};
async function startLieCheck() {
  if (useGlasses) {
    // The PC tracks the face. This phone is the microphone and shows the results.
    const g = generation; await startMicrophone("truth"); if (g !== generation || !listening) return;
    stopCamera(); lies.start(!$("saveTests").hidden && $("saveTest").checked, true); refreshMode();
    navigator.wakeLock?.request("screen").then(lock=>{if(lies.running)wakeLock=lock;else lock.release();}).catch(()=>{}); return;
  }
  const g = generation; startingMic = true; refreshMode(); notice("Loading face tracking…");
  try {
    await audio.resume(); await loadFaceTracker();
  } catch (e) { if (g === generation) { notice("Face tracking could not load. Restart the EDITH server so it can download the files. " + e.message); } return; }
  finally { if (g === generation) { startingMic = false; refreshMode(); } }
  if (g !== generation || purpose !== "truth") return;
  notice(""); await startCamera(); if (!cameraStream || g !== generation) return;
  await startMicrophone("truth"); if (g !== generation) return;
  if (listening) { lies.start(!$("saveTests").hidden && $("saveTest").checked); refreshMode(); } else { stopCamera(); refreshMode(); }
}
async function startMicrophone(intent){
  if(!connected||startingMic||listening)return;
  startingMic = true; $("talk").disabled = true; refreshMode(); notice(""); const g = generation;
  let stream;
  try {
    await audio.resume();
    stream = await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true},video:false});
    if (g !== generation || !connected) { stream.getTracks().forEach(t=>t.stop()); return; }
    micStream = stream;
    if (intent === "enroll" || intent === "standby") await primeCamera();
    await audio.audioWorklet.addModule("/static/pcm-worklet.js");
    if (g !== generation || !connected) { stream.getTracks().forEach(t=>t.stop()); return; }
    micSource = audio.createMediaStreamSource(micStream); worklet = new AudioWorkletNode(audio,"edith-pcm");
    silentGain = audio.createGain(); silentGain.gain.value = 0;
    // Retain any ongoing reply; if it is playing, echo guard mutes the new stream.
    userLine = assistantLine = null; pendingResponse = false;
    wakeDetector = new Segmenter(); // Relearn room noise each time the microphone starts.
    if(intent==="enroll"){training=[];takes=[];wakePhase="enroll";notice("Say “Hey EDITH” once, then pause.");}
    else if(intent==="standby"){wakePhase="standby";}
    worklet.port.onmessage = e => handleMicFrame(e.data);
    micSource.connect(worklet); worklet.connect(silentGain); silentGain.connect(audio.destination);
    listening = true; $("talk").setAttribute("aria-pressed","true"); refreshMode();
    // Interruption or OS-initiated microphone loss must stop streaming.
    for (const track of stream.getAudioTracks()) track.addEventListener("ended", () => { if (g===generation && micStream===stream) { cleanupMic(true); notice("Microphone disconnected."); } });
  } catch(e) { stream?.getTracks().forEach(t=>t.stop()); if(g===generation){cleanupMic(); notice("Microphone unavailable: " + e.message);} }
  finally { if(g===generation){startingMic = false; $("talk").disabled = false; refreshMode();} }
}
const canvas = document.createElement("canvas"), tiny = document.createElement("canvas");
function frame() {
  if (purpose === "truth") return; // Lie check video never leaves the phone.
  const watching = aiLive && shouldForwardWake(voiceMode,wakePhase);
  if(!watching && !remembering)return;
  const video = $("camera"); if (!cameraStream || video.readyState < 2 || !video.videoWidth || !connected) return;
  if (performance.now() - frameLast < 1000) return;
  frameLast = performance.now(); const scale = Math.min(1, 768 / Math.max(video.videoWidth,video.videoHeight));
  canvas.width = Math.round(video.videoWidth * scale); canvas.height = Math.round(video.videoHeight * scale);
  canvas.getContext("2d").drawImage(video,0,0,canvas.width,canvas.height);
  const data = canvas.toDataURL("image/jpeg",.7).split(",")[1];
  if (data.length > 240000) return;
  if (watching) sendInput({type:"frame",data});
  if (!remembering) return;
  // Compare a tiny grayscale copy, so only new scenes are saved.
  tiny.width = tiny.height = SIZE; const small = tiny.getContext("2d",{willReadFrequently:true});
  small.imageSmoothingQuality = "high"; small.drawImage(canvas,0,0,SIZE,SIZE);
  if (picker.wants(brightness(small.getImageData(0,0,SIZE,SIZE).data), performance.now())) send({type:"memory_frame",data});
}
async function primeCamera() {
  // Ask for permission on the tap, so "Hey EDITH" can turn the camera on without a prompt.
  if (cameraPrimed) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:"environment"}},audio:false});
    stream.getTracks().forEach(t=>t.stop()); cameraPrimed = true;
  } catch { notice("Camera not allowed. EDITH will work by voice only."); }
}
$("cameraButton").onclick = () => { if (cameraStream) { stopCamera(); refreshMode(); } else startCamera(); };
$("remember").onclick = () => { if (connected) send({type:"memory_set",on:!remembering}); };
$("memoryOpen").onclick = () => { $("memoryPanel").hidden = !$("memoryPanel").hidden; if (!$("memoryPanel").hidden) send({type:"memory_list"}); };
$("memoryMore").onclick = () => send({type:"memory_list",id:memoryOldest});
$("memoryClear").onclick = () => { if (confirm("Delete every saved photo and note? This cannot be undone.")) { send({type:"memory_clear"}); send({type:"memory_list"}); } };
function onMemory(msg) {
  if (msg.type === "memory_state") {
    if (msg.on !== remembering) { picker.reset(); notice(""); }
    remembering = msg.on;
    $("memoryOpen").textContent = "Memory (" + msg.count + ")";
    $("memoryClear").disabled = !msg.count;
    // The camera was on only to remember; the AI is not using it.
    if (!remembering && cameraStream && !shouldForwardWake(voiceMode,wakePhase)) stopCamera();
    if (msg.saved && !$("memoryPanel").hidden && $("memoryItems").children.length < 10) send({type:"memory_list"});
    refreshMode();
  } else if (msg.type === "memory_items") {
    if (msg.first) $("memoryItems").replaceChildren();
    for (const item of msg.items) { $("memoryItems").append(memoryCard(item)); memoryOldest = item.id; }
    $("memoryMore").hidden = !msg.more;
    $("memoryEmpty").hidden = Boolean($("memoryItems").children.length);
  } else if (msg.type === "memory_photo") {
    const img = $("memoryItems").querySelector(`[data-id="${Number(msg.id)}"] img`);
    if (img && msg.data) { img.src = "data:image/jpeg;base64," + msg.data; img.hidden = false; }
  } else if (msg.type === "memory_match" && aiLive) {
    const body = addLine("MEMORY", msg.item.when), img = document.createElement("img");
    img.className = "memory-photo"; img.alt = msg.item.description || "Saved photo"; img.onload = scroll;
    img.src = "data:image/jpeg;base64," + msg.data; body.parentElement.append(img); scroll();
  }
}
function memoryCard(item) {
  const card = document.createElement("article"); card.className = "memory-card"; card.dataset.id = item.id;
  if (item.photo) {
    const img = document.createElement("img"); img.className = "memory-photo"; img.alt = item.description || "Saved photo"; img.hidden = true;
    card.append(img); send({type:"memory_photo",id:item.id});
  }
  const time = document.createElement("small"); time.textContent = item.when; card.append(time);
  for (const text of [item.note, item.description || (item.photo ? "Not described yet, so EDITH cannot find it." : "")]) {
    if (text) { const p = document.createElement("p"); p.textContent = text; card.append(p); }
  }
  const row = document.createElement("div"); row.className = "mode-options";
  const keep = document.createElement("button"), remove = document.createElement("button"); keep.type = remove.type = "button";
  const label = () => { keep.textContent = item.keep ? "Kept" : "Keep"; keep.setAttribute("aria-pressed", String(item.keep)); };
  label(); remove.textContent = "Delete";
  keep.onclick = () => { item.keep = !item.keep; send({type:"memory_keep",id:item.id,keep:item.keep}); label(); };
  remove.onclick = () => { send({type:"memory_delete",id:item.id}); card.remove(); $("memoryEmpty").hidden = Boolean($("memoryItems").children.length); };
  row.append(keep, remove); card.append(row); return card;
}
async function startCamera() {
  if (!connected || cameraStarting || cameraStream || !shouldForwardWake(voiceMode,wakePhase)) return;
  cameraStarting=true; refreshMode(); const g=generation; let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:frontCamera?"user":"environment"},width:{ideal:640}},audio:false});
    if (g!==generation || !connected || !shouldForwardWake(voiceMode,wakePhase)){stream.getTracks().forEach(t=>t.stop());return;}
    cameraStream=stream; $("camera").srcObject=stream; $("camera").classList.toggle("mirror",frontCamera); $("camera").hidden=false; $("placeholder").hidden=true;
    await $("camera").play(); if(g!==generation || !connected || !shouldForwardWake(voiceMode,wakePhase)){stopCamera();return;}
    $("cameraButton").textContent="Disable camera"; $("vision").textContent="LIVE VISION · 1 FPS"; frameLast=-1000;
    frame(); frameTimer=setInterval(frame,1050);
    // Keep the screen awake: a locked phone closes the camera and the session.
    navigator.wakeLock?.request("screen").then(lock=>{if(cameraStream)wakeLock=lock;else lock.release();}).catch(()=>{});
  }catch(e){stream?.getTracks().forEach(t=>t.stop());if(g===generation){stopCamera();notice("Camera unavailable: "+e.message);}}
  finally{if(g===generation){cameraStarting=false;refreshMode();}}
}
$("textForm").addEventListener("submit",async e=>{
  e.preventDefault(); const text=$("question").value.trim(); if(!connected||!text||listening)return;
  await audio.resume(); stopPlayback(); responding=false; userLine=assistantLine=null; addLine("YOU",text);
  if(sendInput({type:"text",data:text})){ $("question").value="";pendingResponse=true;refreshVoice();}
});
document.addEventListener("visibilitychange",()=>{if(document.hidden && ws){ws.close();reset();notice("Session closed while the app was in the background.");}});
window.addEventListener("pagehide",()=>{ws?.close();reset();});
