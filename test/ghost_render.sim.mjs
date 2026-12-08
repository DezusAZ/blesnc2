// Mount Ghost-Swarm with a manual center, broadcast, and confirm the frames it
// injects are valid Remote ID beacons that decode back to GHOST phantoms at the
// chosen location — i.e. Sky-Watch would see them.
import assert from 'node:assert';
import { parseFrame } from '../app/js/panels/wifi_lib.js';
import { odidFromBeaconBody, decodeAny, foldMessages } from '../app/js/panels/drone_lib.js';

class Node {
  constructor(t){this.nodeType=t==='#text'?3:1;this.tagName=String(t).toUpperCase();this.children=[];this.childNodes=this.children;this.parentNode=null;this.style={};this.dataset={};this.attributes={};this._id='';this.className='';this._value='';this._listeners={};const s=this;this.classList={add:(...c)=>c.forEach(x=>{if(!s.className.split(' ').includes(x))s.className=(s.className+' '+x).trim();}),remove:()=>{},toggle:()=>{},contains:()=>false};}
  set id(v){this._id=v;if(v)byId['#'+v]=this;} get id(){return this._id;}
  set innerHTML(v){this._html=v;} get innerHTML(){return this._html||'';}
  set value(v){this._value=v;} get value(){return this._value;}
  set textContent(v){this._text=v;} get textContent(){return this._text;}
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

const panel=(await import('../app/js/panels/ghost.js')).default;
const ui=await import('../app/js/ui.js');

const frames=[];
const device={ async wifiRawTx(f){frames.push(Uint8Array.from(f));return true;}, async stopTask(){} };
const ctx={device,ui,log:()=>{},toast:()=>{}};

const root=new Node('div');
let err=null;
try{
  await panel.mount(root,ctx);
  // switch center to manual and enter coordinates
  const sel=root.find(n=>n.tagName==='SELECT')[0];
  sel.value='manual'; sel.dispatch('change');
  await new Promise(r=>setTimeout(r,10));
  const latIn=root.find(n=>n.tagName==='INPUT'&&n.attributes.placeholder==='lat')[0];
  const lonIn=root.find(n=>n.tagName==='INPUT'&&n.attributes.placeholder==='lon')[0];
  assert.ok(latIn&&lonIn,'manual lat/lon inputs');
  latIn.value='34.0500'; latIn.dispatch('change'); lonIn.value='-118.2400'; lonIn.dispatch('change');
  const bcast=root.find(n=>n.tagName==='BUTTON'&&n.text().includes('Broadcast swarm'))[0];
  assert.ok(bcast,'broadcast button');
  bcast.click();
  await new Promise(r=>setTimeout(r,120)); // let a couple of frames go out
  panel.unmount();
}catch(e){err=e;}
if(err){console.log('THREW:',err.stack.split('\n').slice(0,6).join('\n'));process.exit(2);}

assert.ok(frames.length>0,'emitted at least one beacon frame');
// decode the first emitted beacon back into a drone record
const fr=parseFrame(frames[0]);
assert.ok(fr,'parses as 802.11');
const odid=odidFromBeaconBody(fr.body);
assert.ok(odid,'beacon carries an ODID payload');
const rec=foldMessages(decodeAny(odid,0));
console.log('emitted frames  :',frames.length);
console.log('decoded id      :',rec.id);
console.log('decoded pos     :',rec.lat?.toFixed(4),rec.lon?.toFixed(4));
let ok=true;
if(!/^GHOST-/.test(rec.id||'')){console.log('FAIL: phantom id is not a GHOST decoy');ok=false;}
if(!(Math.abs(rec.lat-34.05)<0.01&&Math.abs(rec.lon-(-118.24))<0.01)){console.log('FAIL: phantom not near the chosen center');ok=false;}
console.log(ok?'\nPASS — Ghost-Swarm injects valid Remote ID beacons that decode to GHOST phantoms at the chosen center.':'\nFAIL');
process.exit(ok?0:1);
