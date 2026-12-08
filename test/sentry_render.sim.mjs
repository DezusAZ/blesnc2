// Mount Sentry, feed a deauth frame + duplicate-SSID beacons, confirm it mounts,
// renders the three threat cards, and logs an evil-twin note without throwing.
import assert from 'node:assert';
import { buildDeauth, buildBeacon, parseMac } from '../app/js/panels/wifi_lib.js';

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

const panel=(await import('../app/js/panels/sentry.js')).default;
const ui=await import('../app/js/ui.js');

let onFrame=null;
const device={ async wifiSavedList(){return[{ssid:'HomeNet'}];}, async bleScan(){return[];}, onWifiFrame(h){onFrame=h;return()=>{onFrame=null;};}, async wifiMonitorStart(){}, async stopTask(){} };
const logs=[];
const ctx={device,ui,log:(lvl,m)=>logs.push(String(m)),toast:()=>{}};

const root=new Node('div');
let err=null;
try{
  await panel.mount(root,ctx);
  await new Promise(r=>setTimeout(r,10));
  const start=root.find(n=>n.tagName==='BUTTON'&&n.text().includes('Start guarding'))[0];
  assert.ok(start,'start button');
  start.click(); await new Promise(r=>setTimeout(r,40));
  assert.ok(onFrame,'monitor registered');
  const phy=[0xd0,6,0,0,0,0];
  // a couple of deauth frames + two beacons cloning the saved SSID on different BSSIDs
  onFrame(Uint8Array.from([...phy,...buildDeauth(parseMac('aa:aa:aa:aa:aa:aa'),parseMac('ff:ff:ff:ff:ff:ff'),7)]));
  onFrame(Uint8Array.from([...phy,...buildBeacon(parseMac('11:11:11:11:11:11'),'HomeNet',6)]));
  onFrame(Uint8Array.from([...phy,...buildBeacon(parseMac('22:22:22:22:22:22'),'HomeNet',6)]));
  await new Promise(r=>setTimeout(r,20));
}catch(e){err=e;}
if(err){console.log('THREW:',err.stack.split('\n').slice(0,6).join('\n'));process.exit(2);}

const txt=root.text();
let ok=true;
for(const card of ['Deauth flood','Evil-twin AP','BLE spam']) if(!txt.includes(card)){console.log('FAIL: missing card',card);ok=false;}
console.log('threat cards render:',['Deauth flood','Evil-twin AP','BLE spam'].filter(c=>txt.includes(c)).length,'/ 3');
// Regression: the SSID IE must be parsed from the RIGHT offset (skip the 12
// fixed beacon bytes). Before the fix this logged garbage strings; now the
// event log must carry the real cloned SSID "HomeNet" and flag it as a saved
// network. (Asserted against ctx.log — the DOM shim drops plain-string children.)
const evil = logs.find((m) => /duplicate SSID/.test(m)) || '';
const sawRealSsid = evil.includes('"HomeNet"');
const sawSavedFlag = /saved network/.test(evil);
console.log('evil-twin log line:', evil || '(none)');
console.log('evil-twin logs real SSID "HomeNet":', sawRealSsid);
console.log('flags cloned SAVED network       :', sawSavedFlag);
if(!sawRealSsid){console.log('FAIL: evil-twin did not surface the real SSID (offset bug?)');ok=false;}
if(!sawSavedFlag){console.log('FAIL: cloned saved network not flagged');ok=false;}
panel.unmount();
console.log(ok?'\nPASS — Sentry mounts, parses SSIDs at the correct offset, and flags a cloned saved network.':'\nFAIL');
process.exit(ok?0:1);
