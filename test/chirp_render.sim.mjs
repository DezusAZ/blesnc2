// Mount Tag Chirp, scan up a (nameless Apple) tracker, render it with a Ring
// button, then click Ring and assert it drives the AirTag GATT sound write (0xAF).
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

const panel=(await import('../app/js/panels/chirp.js')).default;

let onDev=null; const calls=[];
const hex=(d)=>Array.from(d).map(b=>b.toString(16).padStart(2,'0')).join('');
const device={
  async bleScan(o,cb){onDev=cb;return[];},
  async stopTask(){},
  async gattConnect(a,o){calls.push(['connect',a,o]);},
  async gattEnum(){return[{uuid:'7dfc9000-7d1c-4951-86aa-8d9728f8d66c',characteristics:[{uuid:'7dfc9001-7d1c-4951-86aa-8d9728f8d66c',properties:['write']}]}];},
  async gattSubscribe(u,i){calls.push(['subscribe',u,i]);},
  async gattWrite(u,d,r){calls.push(['write',u.toLowerCase(),hex(d)]);},
  async gattDisconnect(){calls.push(['disconnect']);},
};
const ctx={device,log:()=>{},toast:()=>{}};

const root=new Node('div');
let err=null;
try{
  await panel.mount(root,ctx);
  const scan=root.find(n=>n.tagName==='BUTTON'&&n.text().includes('Scan for trackers'))[0];
  assert.ok(scan,'scan button');
  scan.click(); await new Promise(r=>setTimeout(r,20));
  assert.ok(onDev,'bleScan callback registered');
  // A nameless Apple beacon classifies as a (possible) tracker; addr_type random.
  onDev({ address:'e2:aa:bb:cc:dd:ee', company_id:0x004c, addr_type:1 });
  await new Promise(r=>setTimeout(r,40)); // let the 6s scan's finally re-render
}catch(e){err=e;}
if(err){console.log('THREW:',err.stack.split('\n').slice(0,6).join('\n'));process.exit(2);}

const list=byId['#chirp-list']; const txt=list?list.text():'';
console.log('list has mac      :',/e2:aa:bb:cc:dd:ee/.test(txt));
console.log('list has Ring btn :',!!root.find(n=>n.tagName==='BUTTON'&&/Ring/.test(n.text()))[0]);

const ringBtn=root.find(n=>n.tagName==='BUTTON'&&/^Ring/.test(n.text().trim()))[0];
assert.ok(ringBtn,'ring button present');
ringBtn.click();
await new Promise(r=>setTimeout(r,60)); // playSound is async

const writes=calls.filter(c=>c[0]==='write');
console.log('connected         :',calls.some(c=>c[0]==='connect'));
console.log('wrote 0xAF trigger :',writes.length===1 && writes[0][1]==='7dfc9001-7d1c-4951-86aa-8d9728f8d66c' && writes[0][2]==='af');
console.log('disconnected      :',calls.some(c=>c[0]==='disconnect'));
console.log('random addr passed :',(calls.find(c=>c[0]==='connect')||[])[2]?.addrType===1);

const ok = /e2:aa:bb:cc:dd:ee/.test(txt)
  && calls.some(c=>c[0]==='connect')
  && writes.length===1 && writes[0][2]==='af'
  && calls.some(c=>c[0]==='disconnect');
panel.unmount();
console.log(ok?'\nPASS — Tag Chirp scans, renders a tracker, and rings it via the AirTag sound write.':'\nFAIL');
process.exit(ok?0:1);
