// Mount Tag ID, feed several tracker types, and assert it identifies + groups
// them, shows the field guide, offers Ring only on ringable types, and that
// ringing a ringable tag drives the GATT sound write.
import assert from 'node:assert';
import { TILE_UUIDS, GOOGLE_SVC } from '../app/js/panels/tracker_lib.js';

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

const panel=(await import('../app/js/panels/tagid.js')).default;

let onDev=null; const calls=[];
const hex=(d)=>Array.from(d).map(b=>b.toString(16).padStart(2,'0')).join('');
const device={
  async bleScan(o,cb){onDev=cb;return[];},
  async stopTask(){},
  async gattConnect(a,o){calls.push(['connect',a,o]);},
  async gattEnum(){return[{uuid:'7dfc9000-7d1c-4951-86aa-8d9728f8d66c',characteristics:[{uuid:'7dfc9001-7d1c-4951-86aa-8d9728f8d66c',properties:['write']}]}];},
  async gattSubscribe(){},
  async gattWrite(u,d,r){calls.push(['write',u.toLowerCase(),hex(d)]);},
  async gattDisconnect(){calls.push(['disconnect']);},
};
const ctx={device,log:()=>{},toast:()=>{}};
const u16=(n)=>'0000'+n.toString(16).padStart(4,'0')+'-0000-1000-8000-00805f9b34fb';

const root=new Node('div');
let err=null;
try{
  await panel.mount(root,ctx);
  // field guide present before any scan
  const guide=root.find(n=>/Field guide/.test(n.text()))[0];
  assert.ok(guide,'field guide shown pre-scan');

  root.find(n=>n.tagName==='BUTTON'&&/^Scan/.test(n.text().trim()))[0].click();
  await new Promise(r=>setTimeout(r,20));
  assert.ok(onDev,'scan callback registered');
  onDev({ address:'e2:aa:bb:cc:dd:01', company_id:0x004c, addr_type:1 });         // Apple nameless → ringable
  onDev({ address:'c1:22:33:44:55:02', service_uuids:[u16(TILE_UUIDS[0])] });      // Tile → detect-only
  onDev({ address:'d1:22:33:44:55:03', service_uuids:[u16(GOOGLE_SVC)], name:'Moto Tag' }); // Google → ringable
  await new Promise(r=>setTimeout(r,40));
  // stop the scan loop so the test can proceed to ring cleanly
  root.find(n=>n.tagName==='BUTTON'&&/^Stop/.test(n.text().trim()))[0].click();
  await new Promise(r=>setTimeout(r,40));
}catch(e){err=e;}
if(err){console.log('THREW:',err.stack.split('\n').slice(0,6).join('\n'));process.exit(2);}

const res=byId['#tagid-results']; const txt=res?res.text():'';
const grp=(re)=>re.test(txt);
console.log('Apple group       :',grp(/Apple AirTag/));
console.log('Tile group        :',grp(/Tile/));
console.log('Google group+model:',grp(/Google Find My/)&&grp(/Moto Tag/));
console.log('counts summarised :',/3 trackers identified/.test(txt));

// Ring buttons: Apple + Google are ringable (2); Tile gets no button (detect-only).
const rings=res.find(n=>n.tagName==='BUTTON'&&/Ring/.test(n.text()));
const guideDetectOnly=root.find(n=>/detect-only/.test(n._text||''));
console.log('ring buttons (2)  :',rings.length===2);
console.log('guide detect-only :',guideDetectOnly.length>=1);

rings[0].click();
await new Promise(r=>setTimeout(r,60));
const writes=calls.filter(c=>c[0]==='write');
console.log('ring drove write  :',calls.some(c=>c[0]==='connect')&&writes.length===1);

const ok = grp(/Apple AirTag/)&&grp(/Tile/)&&grp(/Google Find My/)&&grp(/Moto Tag/)
  && /3 trackers identified/.test(txt)
  && rings.length===2 && guideDetectOnly.length>=1
  && calls.some(c=>c[0]==='connect') && writes.length===1;
panel.unmount();
console.log(ok?'\nPASS — Tag ID identifies, groups, and rings only ringable tracker types.':'\nFAIL');
process.exit(ok?0:1);
