// Runs a lie check: face tracking and pitch on this phone, words rated by the server, results on screen.
import {CUES, AnswerTracker, Baseline, Loudness, MAX_ANSWER_MS, MAX_BASELINE_CHUNK_MS, MIN_ANSWER_MS, Measurements, MIN_WORDS, MouthMotion, averageFace, judge, pitch, readFace} from "./deception.mjs?v=19";
const FRAME_MS = 60;
const VERDICT = {lie: "LEANS LIE", truth: "LEANS TRUTH", unclear: "UNCLEAR", unknown: "NOT ENOUGH TO TELL"};
// Open questions with nothing to hide, because one-word answers show little of how a person talks.
const EASY = {
  en: ["Describe your morning, from waking up until now.", "What do you do on a normal working day?", "Describe your home, room by room.", "Tell me about the last film, match or show you watched.", "How do you cook your favourite meal?"],
  ru: ["Расскажите, как прошло ваше утро, с момента пробуждения.", "Чем вы занимаетесь в обычный рабочий день?", "Опишите свой дом, комнату за комнатой.", "Расскажите о последнем фильме, матче или передаче, которые вы смотрели.", "Как вы готовите своё любимое блюдо?"],
  uz: ["Bugun ertalab uyg‘onganingizdan beri nima qilganingizni aytib bering.", "Oddiy ish kuningiz qanday o‘tadi?", "Uyingizni xonama-xona tasvirlab bering.", "Oxirgi ko‘rgan filmingiz, o‘yiningiz yoki ko‘rsatuvingiz haqida gapirib bering.", "Sevimli taomingizni qanday tayyorlaysiz?"],
};
let tracker;
export async function loadFaceTracker() {
  if (tracker) return tracker;
  const {FaceLandmarker, FilesetResolver} = await import("/static/vendor/vision_bundle.mjs");
  const files = await FilesetResolver.forVisionTasks("/static/vendor");
  const create = delegate => FaceLandmarker.createFromOptions(files, {baseOptions: {modelAssetPath: "/static/vendor/face_landmarker.task", delegate}, runningMode: "VIDEO", numFaces: 1, outputFaceBlendshapes: true});
  tracker = await create("GPU").catch(() => create("CPU"));
  return tracker;
}
export function createLieCheck({$, video, send, encode}) {
  let running = false, saving = false, remote = false, baseline, tracking, mouth, loudness, now, frames, last, answer, answers, nextId, face, faceAt, problem, lastFrame, lastVideo, shownAt, heardAt, calm, rated, language;
  function start(save = false, glasses = false) {
    saving = save; remote = glasses;
    baseline = new Baseline(); tracking = new AnswerTracker(); mouth = new MouthMotion(); loudness = new Loudness();
    now = 0; frames = []; last = null; answer = null; answers = new Map(); nextId = 1; face = null; faceAt = -Infinity; problem = "none"; lastFrame = 0; lastVideo = -1; shownAt = 0; heardAt = -Infinity; calm = true; rated = false; language = "en";
    running = true; $("lieResults").replaceChildren(); send({type: "truth_reset", save: saving}); show(); requestAnimationFrame(look);
  }
  function stop() {
    // Stopping right after the last answer still checks it.
    const ms = tracking.last - tracking.started;
    if (answer && !calm && ms >= MIN_ANSWER_MS) { flush(); finish(answer, {ms, span: now - tracking.started, spoken: tracking.spoken}); }
    running = false; answer = null; $("lieVerdict").hidden = true; $("lieLive").replaceChildren(); $("lieState").textContent = "Stopped. Start again for a new baseline.";
  }
  function look(time) {
    if (!running) return;
    requestAnimationFrame(look);
    if (time - shownAt > 400) { shownAt = time; show(); }
    if (remote) return;
    if (time - lastFrame < FRAME_MS || video.readyState < 2 || video.currentTime === lastVideo) return;
    lastFrame = time; lastVideo = video.currentTime;
    let seen; try { seen = readFace(tracker.detectForVideo(video, time)); } catch { seen = null; }
    see(seen);
  }
  // Face measurements made on the PC from the glasses' video.
  function hearFace(found) {
    if (!running || !remote) return;
    const points = []; if (found) for (const [n, x] of Object.entries(found.points)) points[n] = {x};
    see(found ? readFace({faceLandmarks: [points], faceBlendshapes: [{categories: Object.entries(found.shapes).map(([categoryName, score]) => ({categoryName, score}))}]}, .04) : null);
  }
  function see(seen) {
    problem = seen ? seen.problem : "none";
    if (seen && !problem) {
      face = seen; faceAt = performance.now(); mouth.push(faceAt, seen.jaw);
      answer?.addFace(faceAt, seen);
    }
  }
  // Called for every 20 ms of microphone audio.
  function hear(buffer) {
    if (!running) return;
    now += 20;
    const pcm = new Int16Array(buffer), samples = Float32Array.from(pcm, v => v / 32768);
    const loud = loudness.push(samples), clock = performance.now();
    if (loud) heardAt = clock;
    if (answer && loud && last) { const both = new Float32Array(640); both.set(last); both.set(samples, 320); answer.addPitch(pitch(both)); }
    last = samples; frames.push(pcm);
    if (frames.length === 10) flush();
    const event = tracking.push(now, loud && clock - faceAt < 1000 && mouth.moving(clock), answer && !calm ? MAX_ANSWER_MS : MAX_BASELINE_CHUNK_MS);
    if (event?.type === "start") { answer = new Measurements(); calm = !baseline.ready; }
    else if (event) { flush(); if (!event.short) finish(answer, event); answer = null; }
  }
  function flush() {
    if (!frames.length) return;
    const all = new Int16Array(frames.length * 320); frames.forEach((f, i) => all.set(f, i * 320)); frames = [];
    send({type: "truth_audio", data: encode(all.buffer)});
  }
  function finish(measured, {ms, span, spoken}) {
    const features = measured.result(), id = nextId++;
    if (calm) baseline.add(features, spoken);
    const item = {id, calm, features, saved: saving}; answers.set(id, item);
    if (!calm) { item.card = card(id); draw(item, "Checking the words…"); }
    send({type: "truth_answer", id, ms: Math.min(MAX_ANSWER_MS + 2000, Math.round(span + 300)), baseline: calm, ...(saving && {measured: {camera: remote ? "glasses" : "phone", ms, spoken, cues: {...features}, frames: measured.faces.length, face: averageFace(measured.faces)}})});
    rateBaseline(); show();
  }
  // The words of the whole baseline are rated together, because its pieces are too short on their own.
  function rateBaseline() { if (!rated && baseline.ready) { rated = true; send({type: "truth_baseline"}); } }
  function onResult(msg) {
    if (msg.baseline) { if (answers && msg.ratings && msg.words >= MIN_WORDS) baseline.addValues(msg.ratings); return; }
    const item = answers?.get(msg.id); if (!item) return;
    if (msg.words >= 3 && EASY[msg.language]) language = msg.language;
    if (item.calm) { if (msg.error) baseline.failed = true; else baseline.words += msg.words; if (running) { rateBaseline(); show(); } return; }
    const words = msg.ratings && msg.words >= MIN_WORDS ? msg.ratings : {};
    Object.assign(item.features, words); Object.assign(item, {transcript: msg.transcript, conflict: msg.conflict, question: msg.question});
    draw(item, msg.error ? "The words could not be checked. This uses face and voice only." : msg.language === "other" ? "Only English, Russian and Uzbek are supported. Face and voice only." : msg.words < MIN_WORDS ? "Too short to judge the words, so this is face and voice only. Ask for more detail." : "");
    if (item.saved) { const r = judge(item.features, baseline); send({type: "truth_score", id: item.id, score: {lean: r.lean, slight: r.slight, total: r.total, z: Object.fromEntries(r.cues.map(c => [c.key, c.z]))}}); }
  }
  function line(tag, text, name) { const e = document.createElement(tag); e.textContent = text; if (name) e.className = name; return e; }
  function card(id) { const e = document.createElement("article"); e.className = "lie-card"; e.dataset.id = id; $("lieResults").prepend(e); return e; }
  function meter(result) {
    const bar = document.createElement("div"), dot = document.createElement("span"); bar.className = "lie-meter"; bar.setAttribute("aria-hidden", "true");
    dot.style.left = 50 + result.meter * 46 + "%"; bar.append(dot); return bar;
  }
  // What was really true, tapped by the user. Tapping again removes it.
  function labels(item) {
    const row = document.createElement("div"), buttons = [["truth", "It was true"], ["lie", "It was a lie"]].map(([label, text]) => {
      const b = line("button", text, "mode-option"); b.type = "button"; b.dataset.label = label;
      b.onclick = () => { const next = item.label === label ? null : label; if (send({type: "truth_label", id: item.id, label: next})) { item.label = next; mark(); } };
      return b;
    });
    const mark = () => { for (const b of buttons) b.setAttribute("aria-pressed", String(item.label === b.dataset.label)); };
    row.className = "mode-options lie-labels"; mark(); row.append(...buttons); return row;
  }
  // Results still on their way are dropped, and nothing more is sent.
  function clear() { answers = new Map(); $("lieResults").replaceChildren(); }
  function forgetSaved() { for (const item of answers?.values() || []) item.saved = false; for (const e of document.querySelectorAll(".lie-labels")) e.remove(); }
  function draw(item, note) {
    const result = judge(item.features, baseline), e = item.card, leaning = result.lean === "lie" || result.lean === "truth", slight = leaning && result.slight;
    e.dataset.lean = slight ? "slight" : result.lean;
    e.replaceChildren(line("strong", (slight ? "SLIGHTLY " : "") + VERDICT[result.lean]), meter(result));
    if (item.transcript) e.append(line("p", "“" + item.transcript + "”", "lie-quote"));
    const reasons = result.cues.filter(c => Math.abs(c.push) >= .02).slice(0, 4);
    if (reasons.length) {
      const list = document.createElement("ul");
      for (const c of reasons) list.append(line("li", c.name + (c.z > 0 ? ": more" : ": less") + " than their baseline, points to " + (c.push > 0 ? "lie" : "truth")));
      e.append(list);
    } else if (result.lean !== "unknown") e.append(line("p", "Nothing stood out from their baseline."));
    if (item.conflict) e.append(line("p", "May conflict. Earlier: “" + item.conflict.earlier + "” Now: “" + item.conflict.now + "”", "lie-conflict"));
    if (item.question) e.append(line("p", "Ask next: " + item.question));
    const signed = n => (n < 0 ? "−" : "+") + Math.abs(n).toFixed(2), part = group => result.groups.includes(group) ? signed(result.cues.reduce((sum, c) => sum + (c.group === group ? c.push : 0), 0)) : "none";
    if (slight) e.append(line("small", "Weak: honest answers often score this too."));
    e.append(line("small", "Score " + signed(result.total) + " (face " + part("face") + ", voice " + part("voice") + ", words " + part("words") + "). Plus points to lie, minus to truth.", "lie-score"));
    if (note) e.append(line("small", note));
    if (item.saved) e.append(labels(item));
  }
  // Speech counted so far, including what they are saying right now.
  function percent() { return Math.min(99, Math.floor(100 * baseline.progress(tracking.active && calm ? tracking.spoken : 0))); }
  // Shows why nothing is being counted: no sound, or no visible mouth movement.
  function signals(clock) {
    const heard = clock - heardAt < 700, level = Math.round(20 * Math.log10((loudness.rms || 0) + 1e-5));
    return [["Sound", now ? (heard ? "✓ heard" : "too quiet") + " (" + level + " dB)" : "no microphone audio"], ["Mouth", mouth.moving(clock) ? "✓ moving" : "still"], ["Speech counted", (tracking.active ? "✓ yes" : "no")]].map(([name, value]) => {
      const row = document.createElement("div"); row.append(line("span", name), line("span", value)); return row;
    });
  }
  function show() {
    const clock = performance.now(), view = $("lieVerdict"), visible = clock - faceAt < 1000, learning = !baseline.ready || (answer && calm);
    $("lieState").textContent = !visible ? {far: "Face too small. Move closer.", turned: "Face turned away. Film them from the front.", none: "No face found. Point the camera at their face."}[problem || "none"]
      : learning ? "Baseline " + percent() + "%. Learning how they normally talk. Ask: “" + EASY[language][Math.floor(percent() / 20)] + "” Let them talk."
      : answer ? "Listening to their answer…" : "Ready. Ask your question. Each answer is checked when they stop talking.";
    view.hidden = false; view.dataset.lean = "";
    view.textContent = !visible ? "NO FACE" : learning ? "BASELINE " + percent() + "%" : answer ? "LISTENING" : "READY";
    if (learning || !answer) { $("lieLive").replaceChildren(...signals(clock)); return; }
    // Live readings while they speak. The verdict waits for the whole answer and its words.
    const features = answer.result();
    $("lieLive").replaceChildren(...Object.keys(CUES).filter(key => CUES[key].group !== "words").map(key => {
      const z = baseline.z(key, features[key]), row = document.createElement("div");
      row.append(line("span", CUES[key].name), line("span", z === null ? "–" : Math.abs(z) < .5 ? "normal" : z > 0 ? "▲ higher" : "▼ lower"));
      return row;
    }));
  }
  return {start, stop, hear, hearFace, onResult, clear, forgetSaved, get saving() { return running && saving; }, get running() { return running; }};
}
