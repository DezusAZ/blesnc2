// Mount Sky-Watch, feed a synthetic Remote ID beacon frame through the monitor
// path, and assert the drone (id + position + operator) shows up in the list.
import assert from 'node:assert';
import { buildBeacon, parseMac } from '../app/js/panels/wifi_lib.js';
import { ODID_WIFI_OUI, MSG_LEN } from '../app/js/panels/drone_lib.js';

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
  getContext(){return null;} // canvas is a no-op in the shim
  find(p,o=[]){if(p(this))o.push(this);for(const c of this.children)if(c instanceof Node)c.find(p,o);return o;} text(){let s=this._text||'';for(const c of this.children)if(c instanceof Node)s+=c.text();return s;}
}
const byId={};
globalThis.document={createElement:t=>new Node(t),createTextNode:t=>{const n=new Node('#text');n.textContent=String(t);return n;},body:new Node('body'),querySelector:s=>byId[s]||null,querySelectorAll:()=>[]};
globalThis.window={}; // no navigator.geolocation → GPS is a no-op; positions still decode from the beacon
globalThis.requestAnimationFrame=f=>setTimeout(()=>f(),0); globalThis.TextEncoder=TextEncoder;

const panel=(await import('../app/js/panels/drone.js')).default;

// build a Remote ID beacon: pack(BasicID + Location + System) in the ODID vendor IE
function m(bytes){const x=new Uint8Array(MSG_LEN);x.set(bytes.slice(0,MSG_LEN));return x;}
function i32(x,o,v){new DataView(x.buffer).setInt32(o,v,true);} function u16(x,o,v){new DataView(x.buffer).setUint16(o,v,true);}
const bid=m([0x00,0x12]);'DJI-DEMO-001'.split('').forEach((ch,i)=>bid[2+i]=ch.charCodeAt(0));
const loc=m([0x10,0x00,0x2d]);i32(loc,5,Math.round(34.0510*1e7));i32(loc,9,Math.round(-118.2410*1e7));u16(loc,15,Math.round((90+1000)/0.5));
const sys=m([0x40,0x00]);i32(sys,2,Math.round(34.0490*1e7));i32(sys,6,Math.round(-118.2390*1e7));
const pk=new Uint8Array(3+3*MSG_LEN);pk[0]=0xf0;pk[1]=MSG_LEN;pk[2]=3;[bid,loc,sys].forEach((mm,i)=>pk.set(mm,3+i*MSG_LEN));
const vendor=Uint8Array.from([...ODID_WIFI_OUI,0x0d,0x00,...pk]);
const ie=Uint8Array.from([0xdd,vendor.length,...vendor]);
const beacon=buildBeacon(parseMac('aa:bb:cc:00:11:22'),'',6); // header + fixed(12) + basic IEs
// splice our ODID IE into the beacon body (after the 12-byte fixed params which follow the 24-byte header)
const frame=Uint8Array.from([...beacon,...ie]);
const payload=Uint8Array.from([0xd0,6,0,0,0,0,...frame]); // 6-byte PHY prefix (rssi -48, ch 6)

let frameHandler=null;
const device={
  onWifiFrame(h){frameHandler=h;return()=>{frameHandler=null;};},
  async wifiMonitorStart(){}, async bleScan(){return[];}, async stopTask(){},
};
const ctx={device,log:()=>{},toast:()=>{}};

const root=new Node('div');
let err=null;
try{
  await panel.mount(root,ctx);
  const start=root.find(n=>n.tagName==='BUTTON'&&n.text().includes('Start watching'))[0];
  assert.ok(start,'start button');
  start.click(); await new Promise(r=>setTimeout(r,40));
  assert.ok(frameHandler,'monitor registered');
  frameHandler(payload); await new Promise(r=>setTimeout(r,40));
}catch(e){err=e;}
if(err){console.log('THREW:',err.stack.split('\n').slice(0,6).join('\n'));process.exit(2);}

const list=byId['#drone-list']; const txt=list?list.text():'';
console.log('list has drone id :',/DJI-DEMO-001/.test(txt));
console.log('list has position :',/34\.051/.test(txt));
console.log('list has pilot    :',/34\.049/.test(txt));
let ok=true;
if(!/DJI-DEMO-001/.test(txt)){console.log('FAIL: drone id not detected');ok=false;}
if(!/34\.051/.test(txt)){console.log('FAIL: drone position not decoded');ok=false;}
if(!/34\.049/.test(txt)){console.log('FAIL: operator position not decoded');ok=false;}
panel.unmount();
console.log(ok?'\nPASS — Sky-Watch decodes a Remote ID beacon → drone id + position + pilot.':'\nFAIL');
process.exit(ok?0:1);
