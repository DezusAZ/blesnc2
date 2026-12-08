// Mount RF Baseline with a seeded baseline, start Monitor, feed a known (baselined)
// device + a NEW device that persists over time, and assert: the known device is
// tagged "baseline" and never alerts; the new persistent device fires exactly one
// "new persistent emitter" alert and shows the NEW · PERSISTENT badge.
import assert from 'node:assert';

class Node {
  constructor(t){this.nodeType=t==='#text'?3:1;this.tagName=String(t).toUpperCase();this.children=[];this.childNodes=this.children;this.parentNode=null;this.style={};this.dataset={};this.attributes={};this._id='';this.className='';this._value='';this._listeners={};const s=this;this.classList={add:(...c)=>c.forEach(x=>{if(!s.className.split(' ').includes(x))s.className=(s.className+' '+x).trim();}),remove:()=>{},toggle:()=>{},contains:()=>false};}
  set id(v){this._id=v;if(v)byId['#'+v]=this;} get id(){return this._id;}
  set innerHTML(v){this._html=v;} get innerHTML(){return this._html||'';}
  set value(v){this._value=v;} get value(){return this._value;}
  set textContent(v){this._text=v;} get textContent(){return this._text;}
  get firstChild(){return this.children[0]||null;}
  _adopt(k){if(Array.isArray(k))throw new TypeError('append Array');if(k==null)throw new TypeError('append null');if(typeof k==='string')return;if(!(k instanceof Node))throw new TypeError('append non-node');k.parentNode=this;this.children.push(k);}
  append(...k){for(const x of k)this._adopt(x);} appendChild(k){this._adopt(k);return k;}
  removeChild(k){const i=this.children.indexOf(k);if(i>=0)this.children.splice(i,1);return k;} remove(){const p=this.parentNode;if(p)p.removeChild(this);}
  addEventListener(t,f){(this._listeners[t]||=[]).push(f);} dispatch(t,e={}){(this._listeners[t]||[]).forEach(f=>f(e));}
  setAttribute(k,v){this.attributes[k]=v;} getAttribute(k){return this.attributes[k];} click(){this.dispatch('click',{});}
  find(p,o=[]){if(p(this))o.push(this);for(const c of this.children)if(c instanceof Node)c.find(p,o);return o;} text(){let s=this._text||'';for(const c of this.children)if(c instanceof Node)s+=c.text();return s;}
}
const byId={};
globalThis.document={createElement:t=>new Node(t),createTextNode:t=>{const n=new Node('#text');n.textContent=String(t);return n;},body:new Node('body'),querySelector:s=>byId[s]||null,querySelectorAll:()=>[]};
globalThis.window={}; globalThis.requestAnimationFrame=f=>setTimeout(()=>f(),0); globalThis.TextEncoder=TextEncoder;
const store=new Map();
globalThis.localStorage={getItem:k=>store.has(k)?store.get(k):null,setItem:(k,v)=>store.set(k,String(v)),removeItem:k=>store.delete(k)};

// Controllable clock so "persistence over time" is testable without real waits.
let NOW=1000; const realNow=Date.now.bind(Date); Date.now=()=>NOW;

const { fingerprint } = await import('../app/js/panels/baseline_lib.js');
const knownObs={ address:'aa:aa:aa:aa:aa:aa', name:'Known Fridge', company_id:0x1111 };
const knownFp=fingerprint(knownObs);
store.set('blesnc2_baseline_v1', JSON.stringify({ name:'', createdAt:1, keys:{
  [knownFp.key]:{ key:knownFp.key, kind:knownFp.kind, label:'Known Fridge', hits:10, bestRssi:-40, firstSeen:1, lastSeen:1 },
}}));

const panel=(await import('../app/js/panels/baseline.js')).default;

let onDev=null; const toasts=[];
const device={ async bleScan(o,cb){onDev=cb;return[];}, async stopTask(){} };
const ctx={device,log:()=>{},toast:(m)=>toasts.push(m)};

const root=new Node('div');
let err=null;
try{
  await panel.mount(root,ctx);
  // enter Monitor
  root.find(n=>n.tagName==='BUTTON'&&/Monitor/.test(n.text()))[0].click();
  await new Promise(r=>setTimeout(r,20));
  assert.ok(onDev,'scan callback registered');

  // feed the known (baselined) device + a NEW device, three sweeps 35s apart
  const mystery={ address:'bb:bb:bb:bb:bb:bb', name:'Mystery Bug' };
  for (const dt of [0, 35000, 70000]) {
    NOW = 1000 + dt;
    onDev(knownObs);
    onDev(mystery);
    await new Promise(r=>setTimeout(r,15));
  }
  await new Promise(r=>setTimeout(r,30));
}catch(e){err=e;}
Date.now=realNow;
if(err){console.log('THREW:',err.stack.split('\n').slice(0,6).join('\n'));process.exit(2);}

const liveTxt=byId['#baseline-live']?byId['#baseline-live'].text():'';
const alertToasts=toasts.filter(t=>/New persistent emitter/.test(t));
console.log('monitor view rendered :',!!byId['#baseline-live']);
console.log('known shows baseline  :',/baseline/.test(liveTxt));
console.log('new shows PERSISTENT  :',/PERSISTENT/.test(liveTxt));
console.log('alert fired on mystery:',alertToasts.some(t=>/Mystery Bug/.test(t)));
console.log('exactly one alert     :',alertToasts.length===1);
console.log('fridge never alerted  :',!alertToasts.some(t=>/Known Fridge/.test(t)));

const ok = !!byId['#baseline-live']
  && /baseline/.test(liveTxt)
  && /PERSISTENT/.test(liveTxt)
  && alertToasts.some(t=>/Mystery Bug/.test(t))
  && alertToasts.length===1
  && !alertToasts.some(t=>/Known Fridge/.test(t));
panel.unmount();
console.log(ok?'\nPASS — Baseline monitor flags a new persistent emitter once and leaves baselined devices alone.':'\nFAIL');
process.exit(ok?0:1);
