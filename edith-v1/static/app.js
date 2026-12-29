const $ = id => document.getElementById(id);
let ws, audio, worklet, micStream, micSource, silentGain, cameraStream, frameTimer, timer;
let connected = false, listening = false, startingMic = false, cameraStarting = false;
let generation = 0;
let nextPlay = 0, playing = new Set(), userLine, assistantLine, frameLast = 0;
const notice = text => { $("notice").textContent = text; };
const status = text => { $("status").textContent = text; $("status").dataset.online = String(connected); };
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
  playing.clear(); nextPlay = 0;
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
  source.onended = () => { playing.delete(source); if (!playing.size && connected && !listening) status("Ready"); };
  if (!listening) status("Speaking");
}
function onContent(c) {
  if (c.interrupted) stopPlayback();
  if (c.inputTranscription?.text) transcript("YOU", c.inputTranscription.text);
  if (c.outputTranscription?.text) transcript("EDITH", c.outputTranscription.text);
  for (const part of c.modelTurn?.parts || []) {
    if (part.inlineData?.mimeType?.startsWith("audio/pcm") && !listening) playPCM(part.inlineData.data, part.inlineData.mimeType);
  }
  if (c.turnComplete) { userLine = assistantLine = null; if (!listening && !playing.size) status("Ready"); }
}
function cleanupMic(end = false) {
  const wasListening = listening; listening = false;
  if (worklet) { worklet.port.onmessage = null; worklet.disconnect(); }
  micSource?.disconnect(); silentGain?.disconnect(); micStream?.getTracks().forEach(t => t.stop());
  worklet = micSource = silentGain = micStream = null;
  $("talk").setAttribute("aria-pressed", "false"); $("talkLabel").textContent = "Tap to speak";
  if (end && wasListening) { send({type:"audio_end"}); status("Thinking"); }
}
function stopCamera() {
  clearInterval(frameTimer); frameTimer = null;
  cameraStream?.getTracks().forEach(t => t.stop()); cameraStream = null;
  $("camera").srcObject = null; $("camera").hidden = true; $("placeholder").hidden = false;
  $("cameraButton").textContent = "Enable camera"; $("vision").textContent = "VISION OFF";
}
function reset() {
  generation++; connected = false; cleanupMic(); stopCamera(); stopPlayback(); clearInterval(timer);
  if (audio) { audio.close().catch(()=>{}); audio = null; }
  ws = null; $("session").hidden = true; $("login").hidden = false; $("connect").disabled = false;
  $("access").value = ""; startingMic = cameraStarting = false; $("talk").disabled = $("cameraButton").disabled = false; status("Offline");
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
        connected = true; $("login").hidden = true; $("session").hidden = false; status("Ready");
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
$("talk").onclick = async () => {
  if (!connected || startingMic) return;
  if (listening) { cleanupMic(true); return; }
  startingMic = true; $("talk").disabled = true; notice(""); const g = generation;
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
    stopPlayback(); userLine = assistantLine = null;
    worklet.port.onmessage = e => { if (listening) send({type:"audio",data:encode(e.data)}); };
    micSource.connect(worklet); worklet.connect(silentGain); silentGain.connect(audio.destination);
    listening = true; $("talk").setAttribute("aria-pressed","true"); $("talkLabel").textContent = "Tap to finish"; status("Listening");
  } catch(e) { stream?.getTracks().forEach(t=>t.stop()); if(g===generation){cleanupMic(); notice("Microphone unavailable: " + e.message);} }
  finally { if(g===generation){startingMic = false; $("talk").disabled = false;} }
};
const canvas = document.createElement("canvas");
function frame() {
  const video = $("camera"); if (!cameraStream || video.readyState < 2 || !video.videoWidth || !connected) return;
  if (performance.now() - frameLast < 1000) return;
  frameLast = performance.now(); const scale = Math.min(1, 768 / Math.max(video.videoWidth,video.videoHeight));
  canvas.width = Math.round(video.videoWidth * scale); canvas.height = Math.round(video.videoHeight * scale);
  canvas.getContext("2d").drawImage(video,0,0,canvas.width,canvas.height);
  const data = canvas.toDataURL("image/jpeg",.7).split(",")[1];
  if (data.length <= 240000) send({type:"frame",data});
}
$("cameraButton").onclick = async () => {
  if (!connected || cameraStarting) return;
  if (cameraStream) {stopCamera(); return;}
  cameraStarting=true; $("cameraButton").disabled=true; const g=generation; let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:"environment"},width:{ideal:640}},audio:false});
    if (g!==generation || !connected){stream.getTracks().forEach(t=>t.stop());return;}
    cameraStream=stream; $("camera").srcObject=stream; $("camera").hidden=false; $("placeholder").hidden=true;
    await $("camera").play(); if(g!==generation || !connected)return;
    $("cameraButton").textContent="Disable camera"; $("vision").textContent="LIVE VISION · 1 FPS"; frameLast=-1000;
    frame(); frameTimer=setInterval(frame,1050);
  }catch(e){stream?.getTracks().forEach(t=>t.stop());if(g===generation){stopCamera();notice("Camera unavailable: "+e.message);}}
  finally{if(g===generation){cameraStarting=false;$("cameraButton").disabled=false;}}
};
$("textForm").addEventListener("submit",async e=>{
  e.preventDefault(); const text=$("question").value.trim(); if(!connected||!text||listening)return;
  await audio.resume(); stopPlayback(); userLine=assistantLine=null; addLine("YOU",text);
  if(send({type:"text",data:text})){ $("question").value="";status("Thinking");}
});
document.addEventListener("visibilitychange",()=>{if(document.hidden && ws){ws.close();reset();notice("Session closed while the app was in the background.");}});
window.addEventListener("pagehide",()=>{ws?.close();reset();});
