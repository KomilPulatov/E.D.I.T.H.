// EDITH on the iPhone. Swift (App/) reaches the glasses, microphone, network, Keychain and files; this page does the rest.
import { createLieCheck, loadFaceTracker } from "./lie-check.mjs";
import { counts, createTruth, fromBase64, toBase64 } from "./truth.mjs";
const $ = id => document.getElementById(id), native = message => window.webkit.messageHandlers.edith.postMessage(message);
const problem = e => { $("notice").textContent = e?.message || String(e || ""); };
let glasses = {state: "off", message: ""}, glassesOn = false, hasKey = false, starting = false, watching = false, rest = new Uint8Array(0), saved = {answers: 0, labelled: 0};

const truth = createTruth({
  ask: (model, body) => native({type: "gemini", model, body}),
  save: (test, name, data) => native({type: "save", test, name, data}),
  onResult: msg => lies.onResult(msg), onProblem: problem, onSaved: countSaved,
});
const lies = createLieCheck({$, send: truth.send, encode: buffer => toBase64(new Uint8Array(buffer))});

window.edithEvent = (kind, value) => {
  if (kind === "audio") {
    // lie-check.mjs expects 20 ms at a time.
    const all = new Uint8Array([...rest, ...fromBase64(value)]); let at = 0;
    for (; at + 640 <= all.length; at += 640) lies.hear(all.slice(at, at + 640).buffer);
    rest = all.slice(at);
  } else if (kind === "glasses") { glasses = value; if (value.state === "live") watch(); refresh(); }
  else if (kind === "microphone") { problem(value); stop(); }
};
function refresh() {
  const live = glasses.state === "live", manual = glasses.state === "wifi" && glasses.wifi;
  $("status").textContent = live ? "Glasses live" : glassesOn ? "Connecting" : "Offline";
  $("connect").textContent = glassesOn ? "Disconnect glasses" : "Connect glasses"; $("connect").disabled = starting || lies.running;
  $("glassesState").textContent = glassesOn ? glasses.message + (glasses.battery === undefined ? "" : " Battery " + glasses.battery + "%.") : "Turn on the glasses and close the Star Glasses app.";
  $("wifi").hidden = !manual; if (manual) { $("wifiName").textContent = glasses.wifi; $("wifiPassword").textContent = glasses.password; }
  $("view").hidden = !live; $("placeholder").hidden = live;
  $("keyPanel").hidden = hasKey; $("deleteKey").hidden = !hasKey;
  $("vision").textContent = lies.saving ? "● SAVING TEST" : lies.running ? "FACE TRACKING · ON PHONE" : live ? "LIVE" : "VISION OFF";
  $("talk").disabled = starting || (!lies.running && (!live || !hasKey)); $("talkLabel").textContent = starting ? "Starting…" : lies.running ? "Stop lie check" : "Start lie check";
  for (const id of ["micPhone", "micGlasses", "saveTest", "deleteKey"]) $(id).disabled = starting || lies.running;
  $("clearTests").disabled = starting || lies.running || !saved.answers;
  $("savedState").textContent = saved.answers ? "Saved so far: " + saved.answers + (saved.answers === 1 ? " answer, " : " answers, ") + saved.labelled + " marked true or lie." : "Nothing saved yet.";
}
async function countSaved() { try { saved = counts(await native({type: "saved"})); } catch (e) { problem(e); } refresh(); }
// Shows each new picture and measures the face in it. Pictures stay in this phone's memory.
async function watch() {
  if (watching) return; watching = true;
  const canvas = $("view"), draw = canvas.getContext("2d");
  while (glassesOn && glasses.state === "live") {
    try {
      const reply = await fetch("/frame.jpg");
      if (reply.status !== 200) { await new Promise(r => setTimeout(r, 25)); continue; }
      const picture = await createImageBitmap(await reply.blob());
      if (canvas.width !== picture.width) { canvas.width = picture.width; canvas.height = picture.height; }
      draw.drawImage(picture, 0, 0); lies.watch(canvas); picture.close();
    } catch { await new Promise(r => setTimeout(r, 200)); }
  }
  watching = false;
}
async function start() {
  starting = true; problem("Loading face tracking…"); refresh();
  try {
    await loadFaceTracker();
    rest = new Uint8Array(0);
    const name = await native({type: "microphone", on: true, glasses: $("micGlasses").checked});
    $("micName").textContent = "Microphone: " + name + "."; problem(""); lies.start($("saveTest").checked);
  } catch (e) { problem(e); native({type: "microphone", on: false}).catch(() => {}); }
  starting = false; refresh();
}
function stop() { if (lies.running) lies.stop(); native({type: "microphone", on: false}).catch(() => {}); $("micName").textContent = ""; refresh(); }
$("talk").onclick = () => lies.running ? stop() : start();
$("connect").onclick = () => { glassesOn = !glassesOn; problem(""); if (!glassesOn) glasses = {state: "off", message: ""}; native({type: "glasses", on: glassesOn}).catch(problem); refresh(); };
$("keyForm").onsubmit = async e => { e.preventDefault(); const key = $("key").value; $("key").value = ""; try { hasKey = await native({type: "key_set", key}); problem(""); } catch (error) { problem(error); } refresh(); };
$("deleteKey").onclick = async () => { if (!confirm("Delete the Gemini key from this iPhone?")) return; await native({type: "key_delete"}); hasKey = false; refresh(); };
$("clearTests").onclick = async () => { if (!confirm("Delete every saved lie check, including the audio? This cannot be undone.")) return; lies.forgetSaved(); truth.forget(); try { await native({type: "saved_clear"}); } catch (e) { problem(e); } countSaved(); };
native({type: "key_state"}).then(on => { hasKey = on; refresh(); }).catch(problem); countSaved();
