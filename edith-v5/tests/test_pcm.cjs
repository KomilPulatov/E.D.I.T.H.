const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict');
const source = fs.readFileSync(require('node:path').join(__dirname,'../static/pcm-worklet.js'),'utf8');
for (const rate of [48000,44100,16000]) {
  const sent=[]; let C;
  const env={AudioWorkletProcessor:class {constructor(){this.port={postMessage:b=>sent.push(b)}}},sampleRate:rate,registerProcessor:(_,c)=>C=c};
  vm.runInNewContext(source,env);
  const p=new C(); let count=rate;
  while(count>0){const n=Math.min(count,128); p.process([[new Float32Array(n).fill(.5)]]);count-=n;}
  assert.equal(sent.length,50);
  assert.equal(sent[0].byteLength,640);
  assert.equal(new DataView(sent[0]).getInt16(0,true),16383);
}
console.log('PCM tests passed (48 kHz, 44.1 kHz, 16 kHz).');
