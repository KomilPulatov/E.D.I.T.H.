// Speaker-dependent wake-phrase prototype (no network access).
// 16 kHz PCM -> speech segments -> normalized MFCC sequences -> DTW.
export const SAMPLE_COUNT = 320;
const FFT_SIZE = 512, MEL_COUNT = 24, FEATURE_COUNT = 12;
// Frames are 20 ms. A phrase ends after END_QUIET frames of silence.
const MIN_FRAMES = 16, MAX_FRAMES = 110, END_QUIET = 30, QUIET_KEEP = 3;
const NOISE_FLOOR = 1e-2;
const mel = hz => 2595 * Math.log10(1 + hz / 700);
const hz = m => 700 * (10 ** (m / 2595) - 1);
const edge = Array.from({length:MEL_COUNT+2},(_,i)=>Math.floor((FFT_SIZE+1)*hz(mel(100)+(mel(7500)-mel(100))*i/(MEL_COUNT+1))/16000));
const filters = Array.from({length:MEL_COUNT},(_,i)=>{
  const weights = [];
  for(let k=edge[i];k<=edge[i+2];k++) {
    const w=k<edge[i+1]?(k-edge[i])/Math.max(1,edge[i+1]-edge[i]):(edge[i+2]-k)/Math.max(1,edge[i+2]-edge[i+1]);
    if(w>0) weights.push([k,w]);
  }
  return weights;
});
const dct = Array.from({length:FEATURE_COUNT},(_,i)=>Array.from({length:MEL_COUNT},(_,j)=>Math.cos(Math.PI*(i+1)*(j+.5)/MEL_COUNT)));
const windowed = Array.from({length:SAMPLE_COUNT},(_,i)=>.54-.46*Math.cos(2*Math.PI*i/(SAMPLE_COUNT-1)));
function pcmSamples(buffer) {
  const view = new DataView(buffer);
  const a = new Float32Array(view.byteLength/2);
  for(let i=0;i<a.length;i++) a[i]=view.getInt16(i*2,true)/32768;
  return a;
}
function rms(a){return Math.sqrt(a.reduce((s,x)=>s+x*x,0)/a.length);}
function melEnergies(samples) {
  const re = new Float64Array(FFT_SIZE), im = new Float64Array(FFT_SIZE);
  for(let i=0;i<SAMPLE_COUNT;i++) re[i]=(samples[i]-.95*(samples[i-1]||0))*windowed[i];
  // Iterative radix-2 FFT.
  for(let i=1,j=0;i<FFT_SIZE;i++) {
    let bit=FFT_SIZE>>1;
    for(;j&bit;bit>>=1) j^=bit;
    j^=bit;
    if(i<j) [re[i],re[j]]=[re[j],re[i]];
  }
  for(let len=2;len<=FFT_SIZE;len*=2) {
    const theta=-2*Math.PI/len;
    for(let i=0;i<FFT_SIZE;i+=len) for(let k=0;k<len/2;k++){
      const cos=Math.cos(theta*k),sin=Math.sin(theta*k);
      const j=i+k+len/2, a=i+k;
      const r=re[j]*cos-im[j]*sin, q=re[j]*sin+im[j]*cos;
      re[j]=re[a]-r;im[j]=im[a]-q;re[a]+=r;im[a]+=q;
    }
  }
  return filters.map(filter=>filter.reduce((s,[i,w])=>s+w*(re[i]**2+im[i]**2),0));
}
export function features(frames) {
  const energies=frames.map(melEnergies);
  // Ignore detail far below the phrase's loudest band; there it is room noise, not voice.
  const floor=1e-9+Math.max(...energies.map(e=>Math.max(...e)))*NOISE_FLOOR;
  const seq=energies.map(e=>{const bands=e.map(x=>Math.log(x+floor));return dct.map(row=>row.reduce((s,w,i)=>s+w*bands[i],0));});
  // Cepstral mean subtraction removes recording-channel bias. Normalize the
  // phrase's total scale, not each frame's energy, to preserve temporal shape.
  const mean=Array(FEATURE_COUNT).fill(0);
  for(const f of seq) for(let i=0;i<FEATURE_COUNT;i++) mean[i]+=f[i]/seq.length;
  const centered=seq.map(f=>f.map((x,i)=>x-mean[i]));
  const scale=Math.sqrt(centered.reduce((s,f)=>s+f.reduce((t,x)=>t+x*x,0),0)/Math.max(1,seq.length*FEATURE_COUNT));
  return centered.map(f=>f.map(x=>x/Math.max(1,scale)));
}
function frameDistance(a,b){return Math.sqrt(a.reduce((s,x,i)=>s+(x-b[i])**2,0)/a.length);}
export function distance(a,b) {
  if(!a?.length||!b?.length||a.length/b.length<.5||b.length/a.length<.5) return Infinity;
  const n=a.length,m=b.length, band=Math.ceil(Math.max(n,m)*.30);
  let prev=new Float64Array(m+1).fill(Infinity);prev[0]=0;
  for(let i=1;i<=n;i++){
    const curr=new Float64Array(m+1).fill(Infinity);
    const center=i*m/n;
    for(let j=Math.max(1,Math.floor(center-band));j<=Math.min(m,Math.ceil(center+band));j++) {
      curr[j]=frameDistance(a[i-1],b[j-1])+Math.min(prev[j-1],prev[j],curr[j-1]);
    }
    prev=curr;
  }
  return prev[m]/Math.max(n,m);
}
const validTemplate = t => Array.isArray(t) && t.length>=MIN_FRAMES&&t.length<=MAX_FRAMES && t.every(f=>Array.isArray(f)&&f.length===FEATURE_COUNT&&f.every(Number.isFinite));
export function validateTemplates(ts) {return Array.isArray(ts)&&ts.length===3&&ts.every(validTemplate);}
// Two recordings this close count as the same phrase during training.
const SAME_PHRASE = .74;
export function threshold(templates) {
  if(!validateTemplates(templates))return 0;
  const d=[distance(templates[0],templates[1]),distance(templates[0],templates[2]),distance(templates[1],templates[2])].sort((a,b)=>a-b);
  // Keep the threshold bounded even when enrollment examples are inconsistent.
  return Math.min(.74,Math.max(.66,d[1]*1.3+.12));
}
export function match(candidate,templates) {
  if(!validTemplate(candidate)||!validateTemplates(templates))return {accepted:false,score:Infinity,limit:0};
  const scores=templates.map(t=>distance(candidate,t)).sort((a,b)=>a-b);
  const score=(scores[0]+scores[1])/2, limit=threshold(templates);
  return {accepted:score<=limit,score,limit};
}
// Largest group of mutually similar recordings, and the closest-matching one if
// several qualify, so a cough or bad take is outvoted instead of blocking training.
export function consistentSamples(samples) {
  let best=[], spread=Infinity;
  const grow=(group,from,worst)=>{
    if(group.length>best.length||(group.length===best.length&&worst<spread)){best=group;spread=worst;}
    if(group.length===3)return;
    for(let i=from;i<samples.length;i++) {
      if(!validTemplate(samples[i]))continue;
      const next=Math.max(worst,...group.map(g=>distance(g,samples[i])));
      if(next<=SAME_PHRASE)grow([...group,samples[i]],i+1,next);
    }
  };
  grow([],0,0);
  return best;
}
export class Segmenter {
  constructor(){this.heard=0;this.levels=[];this.level=0;this.gate=0;this.reset();}
  reset(){this.frames=[];this.pre=[];this.active=false;this.quiet=0;this.start=0;this.blocked=false;this.rejected=null;}
  push(buffer) {
    this.rejected=null;
    if(buffer.byteLength!==SAMPLE_COUNT*2)return null;
    const a=pcmSamples(buffer), level=rms(a);
    // The quietest moment of the last two seconds tracks steady room noise. It
    // updates during sound too, so a fan or AC can never hold the gate open.
    // Skip digital silence in the first 300 ms, while the microphone starts up.
    if(++this.heard>15||level>1e-4)this.levels.push(level);
    if(this.levels.length>100)this.levels.shift();
    const noise=this.levels.length?Math.min(...this.levels):0;
    this.level=level;this.gate=Math.max(.004,noise*1.8);
    const loud=level>this.gate;
    if(this.blocked){
      if(loud)this.quiet=0;
      else if(++this.quiet>=END_QUIET)this.reset();
      return null;
    }
    if(!this.active) {
      this.start=loud?this.start+1:0;
      this.pre.push(a);if(this.pre.length>4)this.pre.shift();
      if(this.start>=2){this.active=true;this.frames=[...this.pre];this.quiet=0;}
      return null;
    }
    this.quiet=loud?0:this.quiet+1;
    // Keep only a short margin of silence, so "Hey ... EDITH" matches "Hey EDITH".
    if(this.quiet<=QUIET_KEEP)this.frames.push(a);
    if(this.frames.length>MAX_FRAMES){this.blocked=true;this.frames=[];this.quiet=0;this.rejected="long";return null;}
    if(this.quiet>=END_QUIET){
      const phrase=this.frames;
      this.reset();
      if(phrase.length<MIN_FRAMES){this.rejected="short";return null;}
      return features(phrase);
    }
    return null;
  }
}
// Pure routing gate used by UI; no microphone PCM leaves standby/enrollment.
export function shouldForwardWake(mode, phase) {return mode!=="wake"||phase==="active";}
