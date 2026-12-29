import assert from "node:assert/strict";
import { PhotoPicker, SIZE, brightness, changedCells } from "../static/memory.mjs";
const image = (f) => { const d = new Uint8ClampedArray(SIZE*SIZE*4); for (let i=0;i<SIZE*SIZE;i++) d.fill(f(i%SIZE,Math.floor(i/SIZE)),i*4,i*4+3); return brightness(d); };
const desk = image(x => 60+x*6), brighter = image(x => 90+x*6), room = image((x,y) => 200-y*10);
const keys = image((x,y) => 60+x*6+(x<3&&y<2?60:0));
assert.equal(changedCells(desk, brighter), 0);
assert.ok(changedCells(desk, keys) >= 4 && changedCells(desk, keys) < 20);
const saved = (views, seconds) => { const p = new PhotoPicker(), out = []; for (let s=0;s<seconds;s++) if (p.wants(views(s), 1000+s*1000)) out.push(s); return out; };
assert.deepEqual(saved(() => desk, 130), [1,61,121]);                       // Still scene: once a minute.
assert.deepEqual(saved(s => s<30 ? desk : room, 40), [1,31]);               // New scene: once the camera is steady.
assert.deepEqual(saved(s => s<30 ? desk : keys, 40), [1,30]);               // Small object appears.
assert.deepEqual(saved(s => s<5 ? desk : room, 20), [1,11]);                // Never more than one per 10 s.
const moving = saved(s => image((x,y) => (x*37+y*91+s*53)%200), 60);  // Always moving: still saves.
assert.ok(moving.length >= 2 && moving.every((s,i) => !i || s-moving[i-1] >= 20));
console.log("Photo picker tests passed.");
