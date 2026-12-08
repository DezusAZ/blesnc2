// Mount Tag-Sweep, feed a BLE device carrying the Apple Find My service UUID,
// and assert it's classified + rendered as a tracker.
import assert from 'node:assert';
import { FINDMY_SVC } from '../app/js/panels/tracker_lib.js';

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

const panel=(await import('../app/js/panels/tracker.js')).default;

let onDev=null;
const device={ async bleScan(o,cb){onDev=cb;return[];}, async stopTask(){} };
const ctx={device,log:()=>{},toast:()=>{}};

const root=new Node('div');
let err=null;
try{
  await panel.mount(root,ctx);
  const start=root.find(n=>n.tagName==='BUTTON'&&n.text().includes('Start sweep'))[0];
  assert.ok(start,'start button');
  start.click(); await new Promise(r=>setTimeout(r,30));
  assert.ok(onDev,'bleScan callback registered');
  const uuid = '0000' + FINDMY_SVC.toString(16).padStart(4,'0') + '-0000-1000-8000-00805f9b34fb';
  onDev({ address:'e2:11:22:33:44:55', company_id:0x004c, service_uuids:[uuid] });
  await new Promise(r=>setTimeout(r,30));
}catch(e){err=e;}
if(err){console.log('THREW:',err.stack.split('\n').slice(0,6).join('\n'));process.exit(2);}

const list=byId['#tracker-list']; const txt=list?list.text():'';
console.log('list has Find My  :',/Find My/.test(txt));
console.log('list has mac      :',/e2:11:22:33:44:55/.test(txt));
let ok=/Find My/.test(txt) && /e2:11:22:33:44:55/.test(txt);
if(!ok) console.log('FAIL: tracker not classified/rendered');
panel.unmount();
console.log(ok?'\nPASS — Tag-Sweep classifies a Find My device and renders it.':'\nFAIL');
process.exit(ok?0:1);
