import assert from "node:assert/strict";
import {averageFace,AnswerTracker,Baseline,CUES,Loudness,Measurements,MouthMotion,judge,pitch,readFace} from "../static/deception.mjs";
// Pitch: pure tones and a voice-like sum of harmonics, without octave errors. Noise has none.
const tone=(hz,parts=[1])=>Float32Array.from({length:640},(_,i)=>parts.reduce((s,a,k)=>s+a*Math.sin(2*Math.PI*hz*(k+1)*i/16000),0)*.1);
for(const hz of [85,120,210,330]) for(const parts of [[1],[1,.8,.6,.4],[.3,1,.5]]) assert.ok(Math.abs(pitch(tone(hz,parts))/hz-1)<.03,`${hz} ${pitch(tone(hz,parts))}`);
let seed=1;const random=()=>(seed=(seed*16807)%2147483647)/2147483647-.5;
let voiced=0;for(let i=0;i<50;i++)voiced+=pitch(Float32Array.from({length:640},()=>random()*.1))>0;
assert.ok(voiced<5);assert.equal(pitch(new Float32Array(640)),0);
// Baseline: needs both enough chunks and enough speech.
const usual={chin:.1,lips:.1,blink:15,gaze:.2,smile:.2,pitch:4},words={gaps:3,details:5,uncertain:3,corrections:3,logic:7,negative:2,repeats:2};
const b=new Baseline();for(let i=0;i<4;i++)b.add(usual,4000);b.words=60;assert.equal(b.ready,false);b.add(usual,1000);assert.equal(b.ready,true);
// Too few words keeps it open, unless the words cannot be checked or there was plenty of speech.
b.words=30;assert.equal(b.ready,false);assert.equal(b.progress(),.5);b.failed=true;assert.equal(b.ready,true);b.failed=false;b.ms=45000;assert.equal(b.ready,true);b.ms=17000;b.words=60;
assert.equal(b.z("details",1),null);b.addValues(words);
// A small shift is shown, but marked slight. A strong one is not.
const small=judge({...usual,...words,uncertain:5,details:4},b);assert.equal(small.lean,"lie");assert.equal(small.slight,true);
assert.equal(judge({details:1,logic:2,uncertain:8,gaps:0},b).slight,false);
// Behaving as usual is unclear, and only cues the research supports can tip it.
assert.equal(judge({...usual,...words},b).lean,"unclear");
assert.equal(judge({...usual,...words},b).meter,0);
assert.equal(judge({...usual,...words,gaze:1,blink:60,smile:1},b).lean,"unclear");
assert.equal(judge({chin:.3,pitch:8,details:1,logic:2,uncertain:8,gaps:0,corrections:0},b).lean,"lie");
assert.equal(judge({details:9,corrections:7,gaps:7,uncertain:0},b).lean,"truth");
assert.equal(judge({gaze:1,blink:60},b).lean,"unknown");assert.equal(judge({},b).lean,"unknown");
const wild=judge(Object.fromEntries(Object.entries(CUES).map(([k,c])=>[k,c.d>0?1e6:-1e6])),b);assert.equal(wild.meter,1);
for(const c of wild.cues)assert.ok(Math.abs(c.z)<=2);
// Turns: brief noise is ignored, pauses are bridged, long answers are cut.
const run=(t,pattern,max)=>{const out=[];let now=0;for(const [on,ms] of pattern)for(let i=0;i<ms;i+=20){now+=20;const e=t.push(now,on,max);if(e)out.push(e);}return out;};
assert.deepEqual(run(new AnswerTracker(),[[true,200],[false,2000]]),[]);
let events=run(new AnswerTracker(),[[true,2000],[false,800],[true,1000],[false,1900]]);
assert.deepEqual(events.map(e=>e.type),["start","end"]);assert.ok(Math.abs(events[1].ms-3800)<60);assert.equal(events[1].short,false);assert.ok(Math.abs(events[1].spoken-3000)<60);
assert.equal(run(new AnswerTracker(),[[true,500],[false,2000]])[1].short,true);
events=run(new AnswerTracker(),[[true,9000]],8000);assert.ok(events[1].span>=8000&&events[1].span<8100);
// Only a moving mouth counts as speaking.
const still=new MouthMotion(),talking=new MouthMotion();for(let i=0;i<10;i++){still.push(i*60,.1);talking.push(i*60,i%4<2?.05:.25);}
assert.equal(still.moving(600),false);assert.equal(talking.moving(600),true);assert.equal(talking.moving(5000),false);
const loud=new Loudness();for(let i=0;i<200;i++)assert.equal(loud.push(new Float32Array(320).fill(.002)),false);assert.equal(loud.push(new Float32Array(320).fill(.05)),true);
// A distant iPhone is quiet, and a busy phone tracks few frames. Both must still count.
const quiet=new Loudness();for(let i=0;i<200;i++)assert.equal(quiet.push(new Float32Array(320).fill(.0003)),false);assert.equal(quiet.push(new Float32Array(320).fill(.0015)),true);
const slow=new MouthMotion();for(let i=0;i<8;i++)slow.push(i*300,i%2?.05:.1);assert.equal(slow.moving(2100),true);
// Measurements: blinks are counted once each, and too little data gives nothing.
const m=new Measurements();for(let i=0;i<100;i++)m.addFace(i*60,{chin:.2,lips:.1,gaze:0,smile:0,blink:i%25<3?.9:.1});
assert.ok(Math.abs(m.result().blink-4/(99*60/60000))<.01);assert.equal(m.result().pitch,undefined);assert.deepEqual(new Measurements().result(),{});
for(let i=0;i<20;i++)m.addPitch(i<15?200:0);assert.equal(m.result().pitch,12);
// Face reading: a missing, distant or turned face is not measured.
const face=(left,nose,right,shapes=[])=>{const p=[];p[1]={x:nose};p[234]={x:left};p[454]={x:right};return {faceLandmarks:[p],faceBlendshapes:[{categories:shapes}]};};
assert.equal(readFace({faceLandmarks:[],faceBlendshapes:[]}),null);
assert.equal(readFace(face(.4,.42,.44)).problem,"far");assert.equal(readFace(face(.3,.35,.7)).problem,"turned");
assert.equal(readFace(face(.3,.5,.7,[{categoryName:"eyeBlinkLeft",score:1},{categoryName:"eyeBlinkRight",score:.8}])).blink,.9);
assert.deepEqual(averageFace([{all:{jawOpen:.2}},{all:{jawOpen:.4}}]),{jawOpen:.3});assert.deepEqual(averageFace([]),{});
console.log("Lie check pitch, baseline, scoring, turn and face checks passed.");
