import assert from "node:assert/strict";
import {RATINGS, conflict, counts, createTruth, fromBase64, join, rateAnswer, testName, toBase64, wav} from "../Web/truth.mjs";
const good={transcript:"I was at home all day",language:"en",ratings:Object.fromEntries(Object.keys(RATINGS).map(k=>[k,5])),conflict_earlier:"",conflict_now:"",both_possible:true,question:"Who saw you?"};
const reply=answer=>({status:200,text:JSON.stringify({candidates:[{content:{parts:[{text:JSON.stringify(answer)}]}}]})});
const sample=(value,n)=>new Uint8Array(n*2).map((_,i)=>i%2?0:value);
assert.deepEqual(fromBase64(toBase64(sample(7,40000))),sample(7,40000));
const file=wav(sample(1,1600));assert.equal(file.length,44+3200);assert.equal(new DataView(file.buffer).getUint32(24,true),16000);assert.equal(String.fromCharCode(...file.slice(0,4)),"RIFF");
// Only usable answers in the three languages count.
assert.equal((await rateAnswer(sample(1,10),[],async()=>reply(good))).words,6);
assert.deepEqual((({words,language})=>({words,language}))(await rateAnswer(sample(1,10),[],async()=>reply({...good,language:"other"}))),{words:0,language:"other"});
for(const bad of [{...good.ratings,details:11},{...good.ratings,logic:"5"},{}]) await assert.rejects(rateAnswer(sample(1,10),[],async()=>reply({...good,ratings:bad})));
await assert.rejects(rateAnswer(sample(1,10),[],async()=>({status:400,text:""})),/key/);
// A conflict needs two real quotes that cannot both be true.
const check=(conflict_earlier,conflict_now,both_possible=false)=>conflict({conflict_earlier,conflict_now,both_possible},"Kecha men uyda emas edim, kinoga bordim",["Kecha uyda edim.","I like tea."]);
assert.deepEqual(check("Kecha uyda edim","uyda emas edim"),{earlier:"Kecha uyda edim",now:"uyda emas edim"});
for(const none of [["",""],["I was at work","uyda emas edim"],["Kecha uyda edim","I stayed"],["...","kinoga"],["Kecha uyda edim","uyda emas edim",true]]) assert.equal(check(...none),null);
assert.match(testName(new Date(2026,0,2,3,4,5),[1,171,255]),/^20260102-030405-01abff$/);
assert.deepEqual(counts(['{"id":0,"baseline":true}','{"id":1,"baseline":false,"label":"lie"}','{"id":2,"baseline":false}',"broken"]),{answers:2,labelled:1});
// A whole session: audio is cut to the answer, the baseline is rated together, and files are written only when asked.
async function session(save){
  const heard=[],files=new Map(),results=[],problems=[];
  const t=createTruth({ask:async(_,body)=>{const p=JSON.parse(body).contents[0].parts;heard.push([fromBase64(p[0].inlineData.data),p[1].text]);if(heard.length===4)throw Error("quota");return reply({...good,transcript:good.transcript+" "+heard.length});},save:async(test,name,data)=>{files.set(test+"/"+name,fromBase64(data));},onResult:r=>results.push(r),onProblem:p=>problems.push(p),onSaved(){}});
  t.send({type:"truth_reset",save});
  for(const [id,value] of [[1,1],[2,2]]){t.send({type:"truth_audio",data:toBase64(sample(value,1600))});t.send({type:"truth_answer",id,ms:100,baseline:true});}
  t.send({type:"truth_baseline"});t.send({type:"truth_audio",data:toBase64(sample(3,3200))});t.send({type:"truth_answer",id:3,ms:100,baseline:false,measured:{ms:100}});
  t.send({type:"truth_answer",id:4,ms:200,baseline:false});t.send({type:"truth_label",id:3,label:"lie"});
  for(let i=0;i<200&&results.length<5;i++)await new Promise(r=>setTimeout(r,5));await new Promise(r=>setTimeout(r,20));
  return {heard,files,results,problems};
}
let run=await session(false);
assert.equal(run.files.size,0);assert.deepEqual(run.results.map(r=>[r.id,r.baseline,Boolean(r.error)]),[[1,false,false],[2,false,false],[0,true,false],[3,false,true],[4,false,false]]);
assert.deepEqual(run.heard[2][0],wav(join([sample(1,1600),sample(2,1600)])));assert.deepEqual(run.heard[3][0],wav(sample(3,1600)));assert.equal(run.heard[4][0].length,44+6400);
assert.ok(run.heard[1][1].includes("at home all day 1"));assert.ok(!run.heard[2][1].includes("at home all day 1"));assert.deepEqual(run.problems,["quota"]);
run=await session(true);const names=[...run.files.keys()].map(k=>k.split("/")[1]).sort();
assert.deepEqual(names,["0000.json","0001.json","0001.wav","0002.json","0002.wav","0003.json","0003.wav","0004.json","0004.wav"]);
const third=JSON.parse(new TextDecoder().decode([...run.files].find(([k])=>k.endsWith("0003.json"))[1]));assert.equal(third.label,"lie");assert.equal(third.words.error,true);assert.deepEqual(third.measured,{ms:100});
console.log("Lie check words, conflicts, baseline and saving checks passed.");
