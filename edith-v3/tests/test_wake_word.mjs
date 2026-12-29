import assert from "node:assert/strict";
import {Segmenter,features,distance,match,validateTemplates,threshold,shouldForwardWake} from "../static/wake-word.mjs";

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
for(let i=0;i<25;i++)detected=segmenter.push(new ArrayBuffer(640))||detected;
assert.ok(detected);
assert.ok(detected.length>=16);
console.log("Local wake DSP, matching, segmentation and privacy routing checks passed.");
