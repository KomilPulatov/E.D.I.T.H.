import assert from "node:assert/strict";
import {Segmenter,consistentSamples,features,distance,match,validateTemplates,threshold,shouldForwardWake} from "../static/wake-word.mjs";

// Synthetic spectrally distinct syllable patterns exercise DSP/DTW.
// These are not recordings of speech and don't validate real-world accuracy.
function pattern(parts,stretch=1,shift=0){
  let a=[];
  for(const [frequency,duration] of parts){
    for(let frame=0;frame<Math.round(duration*stretch);frame++){
      const samples=new Float32Array(320);
      for(let i=0;i<320;i++){
        const t=(frame*320+i)/16000;
        samples[i]=.12*Math.sin(2*Math.PI*(frequency+shift)*t)+.05*Math.sin(2*Math.PI*(frequency*2+shift)*t);
      }
      a.push(samples);
    }
  }
  return a;
}
const keyword=[[300,15],[900,18],[530,20],[1700,12]];
const other=[[1800,20],[220,20],[2300,22],[700,10]];
const ts=[features(pattern(keyword,1,0)),features(pattern(keyword,1.08,4)),features(pattern(keyword,.93,-4))];
assert.ok(validateTemplates(ts));
const positive=match(features(pattern(keyword,1.05,2)),ts);
const negative=match(features(pattern(other)),ts);
console.log({positive,negative,threshold:threshold(ts)});
assert.ok(positive.accepted);
assert.ok(!negative.accepted);
assert.equal(distance(ts[0],ts[0]),0);
assert.equal(match(ts[0],[]).accepted,false);
assert.equal(shouldForwardWake("wake","standby"),false);
assert.equal(shouldForwardWake("wake","enroll"),false);
assert.equal(shouldForwardWake("wake","idle"),false);
assert.equal(shouldForwardWake("wake","active"),true);
assert.equal(shouldForwardWake("auto","idle"),true);

// A local segmenter must emit one feature sequence only after the trailing pause.
const segmenter=new Segmenter();
function pcm(frame){
  const raw=new ArrayBuffer(640),view=new DataView(raw);
  for(let i=0;i<320;i++)view.setInt16(i*2,Math.max(-32768,Math.min(32767,frame[i]*32767)),true);
  return raw;
}
for(let i=0;i<20;i++)assert.equal(segmenter.push(new ArrayBuffer(640)),null);
for(const frame of pattern(keyword))assert.equal(segmenter.push(pcm(frame)),null);
let detected=null;
for(let i=0;i<35;i++)detected=segmenter.push(new ArrayBuffer(640))||detected;
assert.ok(detected);
assert.ok(detected.length>=16);

// Steady room noise must not hold the gate open, and a pause between the words
// must not split the phrase.
function hear(frames,noise,seg=new Segmenter()){
  let seed=1,found=null;const rnd=()=>(seed=(seed*16807)%2147483647)/2147483647-.5;
  const silent=n=>Array.from({length:n},()=>new Float32Array(320));
  for(const frame of [...silent(100),...frames,...silent(40)])found=seg.push(pcm(frame.map(x=>x+rnd()*2*noise)))||found;
  return found;
}
const gap=n=>Array.from({length:n},()=>new Float32Array(320));
const whole=pattern(keyword), split=[...whole.slice(0,33),...gap(22),...whole.slice(33)];
for(const noise of [.0005,.01,.03])assert.ok(hear(whole,noise),"heard over noise "+noise);
const trained=[0,1,2].map(()=>hear(whole,.0005));
assert.ok(match(hear(split,.0005),trained).accepted);
const short=new Segmenter();let reason=null;
for(const frame of [...gap(20),...whole.slice(0,5),...gap(40)]){short.push(pcm(frame));reason??=short.rejected;}
assert.equal(reason,"short");
// Digital silence at microphone start-up must not make room noise look like speech.
const startup=new Segmenter();let falseStart=null;
for(let i=0;i<200;i++){startup.push(i<10?new ArrayBuffer(640):pcm(new Float32Array(320).map((_,j)=>.02*Math.sin(j*1.7+i))));falseStart??=startup.rejected;}
assert.equal(falseStart,null);
// A bad first take is outvoted instead of blocking training.
const bad=features(pattern(other));
assert.equal(consistentSamples([bad]).length,1);
assert.deepEqual(consistentSamples([bad,...ts]),ts);
assert.equal(consistentSamples([]).length,0);
console.log("Local wake DSP, matching, segmentation and privacy routing checks passed.");
