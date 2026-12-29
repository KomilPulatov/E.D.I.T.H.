import {Segmenter, validateTemplates, distance, match, shouldForwardWake} from "./wake-word.mjs?v=3";
import { ECHO_TAIL_MS, audioFrame, isOutputBusy, voiceStatus } from "./voice-policy.mjs?v=3";
const $ = id => document.getElementById(id);
let ws, audio, worklet, micStream, micSource, silentGain, cameraStream, frameTimer, timer;
let connected = false, listening = false, startingMic = false, cameraStarting = false;
let generation = 0;
let voiceMode = "manual", responding = false, holdUntil = 0, tailTimer;
let pendingResponse = false;
let wakePhase = "idle", wakeTemplates = [], training = [], wakeReplyComplete = false, wakeTimer, wakeSpeechStarted = false;
const phraseStore = "edith-wake-template-v1";
const wakeDetector = new Segmenter();
try { const saved = JSON.parse(localStorage.getItem(phraseStore)||"null"); if(validateTemplates(saved)) wakeTemplates=saved; } catch {}
let nextPlay = 0, playing = new Set(), userLine, assistantLine, frameLast = 0;
const notice = text => { $("notice").textContent = text; };
const status = text => { $("status").textContent = text; $("status").dataset.online = String(connected); };
function voiceState() {
  return {connected, listening, responding, queued:playing.size, now:performance.now(), holdUntil};
}
function refreshVoice() {
  if (wakePhase==="active" && wakeReplyComplete && !isOutputBusy(voiceState())) returnToStandby();
  if (connected) {
    if(wakePhase==="enroll") status("Training");
    else if(wakePhase==="standby") status("Standby");
    else if(wakePhase==="active" && !isOutputBusy(voiceState()) && !wakeSpeechStarted) status("Ask now");
    else status(pendingResponse && !isOutputBusy(voiceState()) ? "Thinking" : voiceStatus(voiceState()));
  }
  const muted = listening && isOutputBusy(voiceState());
  const local = listening && !shouldForwardWake(voiceMode,wakePhase);
  const label = listening ? (local ? "Microphone live · processed locally only" : muted ? "Microphone muted during reply" : "Microphone live · audio sent to Gemini") : "Microphone off";
  if ($("micState").textContent !== label) $("micState").textContent = label;
  $("micState").dataset.active = String(listening && !muted);
  $("question").disabled = listening;
  $("textForm").querySelector("button").disabled = listening;
}
function refreshMode() {
  $("manualMode").setAttribute("aria-pressed", String(voiceMode === "manual"));
  $("autoMode").setAttribute("aria-pressed", String(voiceMode === "auto"));
  $("wakeMode").setAttribute("aria-pressed", String(voiceMode === "wake"));
  $("manualMode").disabled = $("autoMode").disabled = $("wakeMode").disabled = listening || startingMic;
  $("wakeSetup").hidden = voiceMode !== "wake";
  $("enrolled").textContent = wakePhase==="enroll" ? training.length+"/3" : wakeTemplates.length===3 ? "Trained" : "Not trained";
  $("trainWake").disabled = $("forgetWake").disabled = listening || startingMic;
  $("forgetWake").disabled ||= !wakeTemplates.length;
  if(voiceMode==="wake"){
    $("talkLabel").textContent = wakePhase==="enroll" ? "Cancel training" : listening ? "Stop wake mode" : "Start wake standby";
    $("wakeHelp").textContent = wakePhase==="enroll" ? "Say “Hey EDITH” once, then pause until the sample is accepted." : wakePhase==="standby" ? "Say “Hey EDITH” and pause for the activation tone." : wakePhase==="active" ? "Ask one question. EDITH returns to standby after answering." : wakeTemplates.length===3 ? "Voice features are stored on this browser when local storage is available." : "Say “Hey EDITH” three times, pausing between samples. Phrase features stay on this phone.";
  } else {
    $("talkLabel").textContent = listening ? (voiceMode === "auto" ? "Stop microphone" : "Tap to finish") : (voiceMode === "auto" ? "Start hands-free" : "Tap to speak");
  }
  $("cameraButton").disabled = cameraStarting || (voiceMode==="wake" && wakePhase!=="active");
  refreshVoice();
}
function setVoiceMode(mode) {
  if (listening || startingMic) return;
  voiceMode = mode;
  if(mode==="wake") stopCamera();
  refreshMode();
}
$("manualMode").onclick = () => setVoiceMode("manual");
$("autoMode").onclick = () => setVoiceMode("auto");
$("wakeMode").onclick = () => setVoiceMode("wake");
$("trainWake").onclick = () => startMicrophone("enroll");
$("forgetWake").onclick = () => { wakeTemplates=[]; try{localStorage.removeItem(phraseStore);}catch{} refreshMode(); notice("Wake phrase forgotten."); };
function acceptTraining(sample) {
  // Enrollment examples need broadly comparable durations and feature patterns.
  if(training.length && Math.min(...training.map(t=>distance(sample,t)))>1.15){notice("Sample differs too much. Repeat the same phrase clearly.");return;}
  training.push(sample); notice("Sample "+training.length+" of 3 accepted.");
  if(training.length===3){
    wakeTemplates=training.slice();
    try{localStorage.setItem(phraseStore,JSON.stringify(wakeTemplates));notice("Wake phrase trained and saved on this browser.");}catch{notice("Wake phrase trained for this tab only.");}
    cleanupMic(false);
  } else refreshMode();
}
function activateWake() {
  if(wakePhase!=="standby")return;
  wakePhase="active";wakeReplyComplete=false;wakeSpeechStarted=false;pendingResponse=false;
  userLine=assistantLine=null;clearTimeout(wakeTimer);
  // A brief single interface tone confirms activation. Do not upload the tone.
  if(audio?.state==="running"){
    try{
      const osc=audio.createOscillator(),gain=audio.createGain(),now=audio.currentTime;
      osc.frequency.value=740;gain.gain.setValueAtTime(.045,now);gain.gain.exponentialRampToValueAtTime(.001,now+.12);
      osc.connect(gain);gain.connect(audio.destination);osc.start(now);osc.stop(now+.14);
    }catch{}
  }
  holdUntil=performance.now()+350;
  clearTimeout(tailTimer);tailTimer=setTimeout(refreshVoice,365);
  notice("Wake phrase detected. Ask after the tone.");
  wakeTimer=setTimeout(()=>{if(wakePhase==="active"){notice("Wake window expired. Say “Hey EDITH” again.");returnToStandby();}},25000);
  refreshMode();
}
function returnToStandby(){
  if(wakePhase!=="active")return;
  wakePhase="standby";wakeReplyComplete=false;wakeSpeechStarted=false;pendingResponse=false;
  clearTimeout(wakeTimer);wakeDetector.reset();stopCamera();
  send({type:"audio_end"});refreshMode();
}
function handleMicFrame(buffer){
  if(!listening||!connected)return;
  if(!shouldForwardWake(voiceMode,wakePhase)){
    if(wakePhase==="standby"&&isOutputBusy(voiceState())){wakeDetector.reset();return;}
    const sample=wakeDetector.push(buffer);
    if(!sample)return;
    if(wakePhase==="enroll")acceptTraining(sample);
    if(wakePhase==="standby"){
      const result=match(sample,wakeTemplates);
      if(result.accepted)activateWake();
    }
    return;
  }
  if(wakePhase==="active"&&!isOutputBusy(voiceState())&&!wakeSpeechStarted){
    const samples=new DataView(buffer);let sum=0;
    for(let i=0;i<samples.byteLength;i+=2){const x=samples.getInt16(i,true)/32768;sum+=x*x;}
    if(Math.sqrt(sum/(samples.byteLength/2))>.012){wakeSpeechStarted=true;refreshVoice();}
  }
  const out=audioFrame(buffer,voiceState());if(out)send({type:"audio",data:encode(out)});
}
function send(event) {
  if (ws?.readyState !== WebSocket.OPEN) return false;
  // Prevent runaway backlog on a weak connection.
  if (ws.bufferedAmount > 500000) { notice("Network is too slow. Please reconnect."); ws.close(); return false; }
  ws.send(JSON.stringify(event)); return true;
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
  else { assistantLine ??= addLine(role); assistantLine.textContent += text; }
  scroll();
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
  if (c.inputTranscription?.text) transcript("YOU", c.inputTranscription.text);
  if (c.outputTranscription?.text) { responding = true; pendingResponse = false; transcript("EDITH", c.outputTranscription.text); }
  for (const part of c.modelTurn?.parts || []) {
    if (part.inlineData?.mimeType?.startsWith("audio/pcm")) { responding = true; pendingResponse = false; playPCM(part.inlineData.data, part.inlineData.mimeType); }
  }
  if(wakePhase==="active" && (c.outputTranscription?.text || c.modelTurn?.parts?.length)){
    clearTimeout(wakeTimer);wakeTimer=setTimeout(()=>{if(wakePhase==="active"){stopPlayback();responding=false;returnToStandby();notice("Wake window ended.");}},75000);
  }
  if (c.generationComplete || c.turnComplete) { responding = false; pendingResponse = false; }
  if(wakePhase==="active" && c.turnComplete)wakeReplyComplete=true;
  if (c.turnComplete) userLine = assistantLine = null;
  refreshVoice();
}
function cleanupMic(end = false) {
  const wasListening = listening, forwarded = shouldForwardWake(voiceMode,wakePhase);
  listening = false; wakePhase="idle"; training=[]; wakeReplyComplete=false; wakeSpeechStarted=false; clearTimeout(wakeTimer);wakeDetector.reset();
  if(voiceMode==="wake")stopCamera();
  if (worklet) { worklet.port.onmessage = null; worklet.disconnect(); }
  micSource?.disconnect(); silentGain?.disconnect(); micStream?.getTracks().forEach(t => t.stop());
  worklet = micSource = silentGain = micStream = null;
  $("talk").setAttribute("aria-pressed", "false");
  if (end && wasListening && forwarded) {
    send({type:"audio_end"});
    // Auto VAD may already have ended the turn; stopping the mic is not another request.
    pendingResponse = voiceMode === "manual" && !responding && !playing.size;
  }
  refreshMode();
}
function stopCamera() {
  clearInterval(frameTimer); frameTimer = null;
  cameraStream?.getTracks().forEach(t => t.stop()); cameraStream = null;
  $("camera").srcObject = null; $("camera").hidden = true; $("placeholder").hidden = false;
  $("cameraButton").textContent = "Enable camera"; $("vision").textContent = "VISION OFF";
}
function reset() {
  generation++; connected = false; responding = pendingResponse = false; cleanupMic(); stopCamera(); stopPlayback(); clearInterval(timer);
  if (audio) { audio.close().catch(()=>{}); audio = null; }
  ws = null; $("session").hidden = true; $("login").hidden = false; $("connect").disabled = false;
  $("access").value = ""; startingMic = cameraStarting = false; $("talk").disabled = $("cameraButton").disabled = false; voiceMode = "manual"; refreshMode(); status("Offline");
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
        connected = true; $("login").hidden = true; $("session").hidden = false; $("messages").replaceChildren(); userLine = assistantLine = null; refreshMode();
        let seconds = msg.limit || 600;
        const tick = () => { $("sessionTime").textContent = Math.floor(seconds/60) + ":" + String(seconds%60).padStart(2,"0"); if (seconds-- <= 0) socket.close(); };
        tick(); timer = setInterval(tick,1000);
      } else if (msg.type === "content") onContent(msg.data);
      else if (msg.type === "notice" || msg.type === "error") notice(msg.message);
    };
    socket.onerror = () => { if (ws === socket) notice("Connection failed. Check that the EDITH server is running."); };
    socket.onclose = () => { if (ws === socket) reset(); };
  } catch(e) { notice(e.message); reset(); }
});
$("disconnect").onclick = () => { ws?.close(); reset(); notice("Session ended."); };
$("clear").onclick = () => { $("messages").replaceChildren(); userLine = assistantLine = null; };
$("talk").onclick = () => {
  if (!connected || startingMic)return;
  if(listening){cleanupMic(true);return;}
  if(voiceMode==="wake" && !validateTemplates(wakeTemplates)){notice("Train the wake phrase first.");return;}
  return startMicrophone(voiceMode==="wake"?"standby":"normal");
};
async function startMicrophone(intent){
  if(!connected||startingMic||listening)return;
  startingMic = true; $("talk").disabled = true; refreshMode(); notice(""); const g = generation;
  let stream;
  try {
    await audio.resume();
    stream = await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true},video:false});
    if (g !== generation || !connected) { stream.getTracks().forEach(t=>t.stop()); return; }
    micStream = stream;
    await audio.audioWorklet.addModule("/static/pcm-worklet.js");
    if (g !== generation || !connected) { stream.getTracks().forEach(t=>t.stop()); return; }
    micSource = audio.createMediaStreamSource(micStream); worklet = new AudioWorkletNode(audio,"edith-pcm");
    silentGain = audio.createGain(); silentGain.gain.value = 0;
    // Retain any ongoing reply; if it is playing, echo guard mutes the new stream.
    userLine = assistantLine = null; pendingResponse = false;
    wakeDetector.reset();
    if(intent==="enroll"){training=[];wakePhase="enroll";notice("Say “Hey EDITH” once, then pause.");}
    else if(intent==="standby"){wakePhase="standby";notice("Wake standby is local. Say “Hey EDITH”.");}
    worklet.port.onmessage = e => handleMicFrame(e.data);
    micSource.connect(worklet); worklet.connect(silentGain); silentGain.connect(audio.destination);
    listening = true; $("talk").setAttribute("aria-pressed","true"); refreshMode();
    // Interruption or OS-initiated microphone loss must stop streaming.
    for (const track of stream.getAudioTracks()) track.addEventListener("ended", () => { if (g===generation && micStream===stream) { cleanupMic(true); notice("Microphone disconnected."); } });
  } catch(e) { stream?.getTracks().forEach(t=>t.stop()); if(g===generation){cleanupMic(); notice("Microphone unavailable: " + e.message);} }
  finally { if(g===generation){startingMic = false; $("talk").disabled = false; refreshMode();} }
}
const canvas = document.createElement("canvas");
function frame() {
  if(!shouldForwardWake(voiceMode,wakePhase))return;
  const video = $("camera"); if (!cameraStream || video.readyState < 2 || !video.videoWidth || !connected) return;
  if (performance.now() - frameLast < 1000) return;
  frameLast = performance.now(); const scale = Math.min(1, 768 / Math.max(video.videoWidth,video.videoHeight));
  canvas.width = Math.round(video.videoWidth * scale); canvas.height = Math.round(video.videoHeight * scale);
  canvas.getContext("2d").drawImage(video,0,0,canvas.width,canvas.height);
  const data = canvas.toDataURL("image/jpeg",.7).split(",")[1];
  if (data.length <= 240000) send({type:"frame",data});
}
$("cameraButton").onclick = async () => {
  if (!connected || cameraStarting || !shouldForwardWake(voiceMode,wakePhase)) return;
  if (cameraStream) {stopCamera(); return;}
  cameraStarting=true; $("cameraButton").disabled=true; const g=generation; let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:"environment"},width:{ideal:640}},audio:false});
    if (g!==generation || !connected || !shouldForwardWake(voiceMode,wakePhase)){stream.getTracks().forEach(t=>t.stop());return;}
    cameraStream=stream; $("camera").srcObject=stream; $("camera").hidden=false; $("placeholder").hidden=true;
    await $("camera").play(); if(g!==generation || !connected || !shouldForwardWake(voiceMode,wakePhase)){stopCamera();return;}
    $("cameraButton").textContent="Disable camera"; $("vision").textContent="LIVE VISION · 1 FPS"; frameLast=-1000;
    frame(); frameTimer=setInterval(frame,1050);
  }catch(e){stream?.getTracks().forEach(t=>t.stop());if(g===generation){stopCamera();notice("Camera unavailable: "+e.message);}}
  finally{if(g===generation){cameraStarting=false;refreshMode();}}
};
$("textForm").addEventListener("submit",async e=>{
  e.preventDefault(); const text=$("question").value.trim(); if(!connected||!text||listening)return;
  await audio.resume(); stopPlayback(); responding=false; userLine=assistantLine=null; addLine("YOU",text);
  if(send({type:"text",data:text})){ $("question").value="";pendingResponse=true;refreshVoice();}
});
document.addEventListener("visibilitychange",()=>{if(document.hidden && ws){ws.close();reset();notice("Session closed while the app was in the background.");}});
window.addEventListener("pagehide",()=>{ws?.close();reset();});
