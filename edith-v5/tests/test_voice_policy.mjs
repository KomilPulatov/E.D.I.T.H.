import assert from "node:assert/strict";
import { audioFrame, isOutputBusy, voiceStatus, ECHO_TAIL_MS } from "../static/voice-policy.mjs";
const raw = new Uint8Array([1, 2, 3, 4]).buffer;
const mic = {connected:true,listening:true,responding:false,queued:0,now:100,holdUntil:0};
assert.equal(audioFrame(raw,mic),raw);
assert.equal(voiceStatus(mic),"Listening");
for (const state of [{...mic,responding:true},{...mic,queued:1},{...mic,holdUntil:100+ECHO_TAIL_MS}]) {
  assert.equal(isOutputBusy(state),true);
  assert.deepEqual([...new Uint8Array(audioFrame(raw,state))],[0,0,0,0]);
  assert.equal(voiceStatus(state),"Speaking");
}
assert.equal(audioFrame(raw,{...mic,now:321,holdUntil:320}),raw);
assert.equal(audioFrame(raw,{...mic,listening:false}),null);
assert.equal(audioFrame(raw,{...mic,connected:false}),null);
assert.equal(voiceStatus({...mic,listening:false}),"Ready");
assert.equal(voiceStatus({...mic,connected:false}),"Offline");
console.log("Voice mode and echo-guard policy tests passed.");
