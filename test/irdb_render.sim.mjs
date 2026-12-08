// Mount the IR Remote DB panel against a fixture index + .ir files and drive it like
// a user: browse → search → open a remote → fire buttons through a mock Nano. Checks
// the exact codes sent (NEC LG power 0x20DF10EF, Samsung32 0xE0E040BF, a raw), that
// unsendable buttons (raw too long for one frame, RCA protocol) are disabled and never
// reach the device, Save-to-library, Enter-opens-top-hit, and the no-database fallback.
import assert from 'node:assert';
import { INDEX_VERSION } from '../app/js/panels/irdb_lib.js';

class Node {
  constructor(t){this.nodeType=t==='#text'?3:1;this.tagName=String(t).toUpperCase();this.children=[];this.childNodes=this.children;this.parentNode=null;this.style={};this.dataset={};this.attributes={};this._id='';this.className='';this._value='';this._listeners={};const s=this;this.classList={add:(...c)=>c.forEach(x=>{if(!s.className.split(' ').includes(x))s.className=(s.className+' '+x).trim();}),remove:()=>{},toggle:()=>{},contains:()=>false};}
  set id(v){this._id=v;if(v)byId['#'+v]=this;} get id(){return this._id;}
  set innerHTML(v){this._html=v;} get innerHTML(){return this._html||'';}
  set value(v){this._value=v;} get value(){return this._value;}
  set textContent(v){this._text=v;this.children.length=0;} get textContent(){return this.text();}
  get firstChild(){return this.children[0]||null;}
  _adopt(k){if(Array.isArray(k))throw new TypeError('append Array');if(k==null)throw new TypeError('append null');if(typeof k==='string')return;if(!(k instanceof Node))throw new TypeError('append non-node');k.parentNode=this;this.children.push(k);}
  append(...k){for(const x of k)this._adopt(x);} appendChild(k){this._adopt(k);return k;}
  removeChild(k){const i=this.children.indexOf(k);if(i>=0)this.children.splice(i,1);return k;} remove(){const p=this.parentNode;if(p)p.removeChild(this);}
  addEventListener(t,f){(this._listeners[t]||=[]).push(f);} dispatch(t,e={}){(this._listeners[t]||[]).forEach(f=>f(e));}
  setAttribute(k,v){this.attributes[k]=v;} getAttribute(k){return this.attributes[k];} click(){if(this.isDisabled())return;this.dispatch('click',{});}
  isDisabled(){return this.disabled===true||(this.disabled!==false&&this.attributes.disabled===true);}
  find(p,o=[]){if(p(this))o.push(this);for(const c of this.children)if(c instanceof Node)c.find(p,o);return o;} text(){let s=this._text||'';for(const c of this.children)if(c instanceof Node)s+=c.text();return s;}
}
const byId={};
globalThis.document={createElement:t=>new Node(t),createTextNode:t=>{const n=new Node('#text');n._text=String(t);return n;},body:new Node('body'),querySelector:s=>byId[s]||null,querySelectorAll:()=>[]};
globalThis.window={}; globalThis.requestAnimationFrame=f=>setTimeout(()=>f(),0);
const store=new Map();
globalThis.localStorage={getItem:k=>store.has(k)?store.get(k):null,setItem:(k,v)=>store.set(k,String(v)),removeItem:k=>store.delete(k)};

// ---- fixtures ----
const hdr='Filetype: IR signals file\nVersion: 1\n';
const parsed=(n,p,a,c)=>`#\nname: ${n}\ntype: parsed\nprotocol: ${p}\naddress: ${a} 00 00 00\ncommand: ${c} 00 00 00\n`;
const raw=(n,t)=>`#\nname: ${n}\ntype: raw\nfrequency: 38000\nduty_cycle: 0.330000\ndata: ${t.join(' ')}\n`;
const SHORT=[9000,4500,560,560,560,1690,560];
const LONG=Array.from({length:300},(_,i)=>i%2?1300:420);
const FRAME=[9000,4500,...Array.from({length:64},(_,i)=>i%2?(i%4===1?1690:560):560),560];
const REPEATED=[...FRAME]; for(let i=0;i<30;i++) REPEATED.push(96000,9000,2250,560);
const FILES={
  lg01: hdr+parsed('Power','NEC','04','08')+parsed('Vol_up','NEC','04','02')+raw('Short_raw',SHORT)+raw('AC_long',LONG)+raw('Held_raw',REPEATED),
  sam1: hdr+parsed('Power','Samsung32','07','02'),
  rca1: hdr+parsed('Power','RCA','0F','54')+parsed('Mute','NEC','04','09'),
};
const INDEX={ v:INDEX_VERSION, source:{commit:'abc1234',date:'2026-04-11'}, stats:{remotes:3}, cats:['TVs','ACs'],
  rows:[
    ['lg01',0,'LG','LG Test TV',0,5,4,'TVs/LG/LG_Test_TV.ir'],
    ['sam1',0,'Samsung','Samsung Test',0,1,1,'TVs/Samsung/Samsung_Test.ir'],
    ['rca1',1,'Boulanger','Boulanger Essentiel',0,2,1,'ACs/Boulanger/Essentiel.ir'],
    ['lgac',1,'LG','LG Big AC',0,6,0,'ACs/LG/LG_Big_AC.ir'],
  ]};
let serveIndex=true;
globalThis.fetch=async(url)=>{
  if(url==='irdb/index.json') return serveIndex?{ok:true,json:async()=>JSON.parse(JSON.stringify(INDEX))}:{ok:false,status:404};
  const m=/^irdb\/f\/(\w+)\.ir$/.exec(url);
  if(m&&FILES[m[1]]) return {ok:true,text:async()=>FILES[m[1]]};
  return {ok:false,status:404};
};

const sent=[];
const device={ async irTx(code,rep){sent.push({k:'code',...code,rep});return null;}, async irRawTx(r){sent.push({k:'raw',khz:r.khz,n:r.timings.length});return null;} };
const toasts=[]; const ctx={device,log:()=>{},toast:(m)=>toasts.push(m)};
const tick=(ms=10)=>new Promise(r=>setTimeout(r,ms));
const btnByText=(root,re)=>root.find(n=>n.tagName==='BUTTON'&&re.test(n.text()));

const panel=(await import('../app/js/panels/irdb.js')).default;
const root=new Node('div');
const checks=[];
const check=(name,ok)=>{checks.push([name,!!ok]);console.log(`${ok?'  ok  ':'  FAIL'} ${name}`);};
let err=null;
try{
  await panel.mount(root,ctx);
  check('browse view lists categories', btnByText(root,/^TVs · 2$/).length===1 && btnByText(root,/^ACs · 2$/).length===1);

  // search "lg" via the debounced input
  const input=root.find(n=>n.tagName==='INPUT'&&n.attributes.type==='search'||n.type==='search')[0];
  input.value='lg'; input.dispatch('input'); await tick(160);
  const res=byId['#irdb-results'];
  check('search finds the LG remote', /LG Test TV/.test(res.text()) && !/Samsung Test/.test(res.text()));
  check('0-sendable LG remote hidden by default, with a "Show them" link', !/LG Big AC/.test(res.text()) && /1 more remote with no buttons the Nano can send/.test(res.text()));
  res.find(n=>n.tagName==='A'&&/Show them/.test(n.text()))[0].dispatch('click',{preventDefault(){}});
  check('"Show them" reveals it', /LG Big AC/.test(byId['#irdb-results'].text()));
  byId['#irdb-results'].find(n=>n.tagName==='A'&&/Hide them/.test(n.text()))[0].dispatch('click',{preventDefault(){}});
  check('result shows sendable badge 4/5', /4\/5/.test(res.text()));

  // open it
  res.find(n=>n.tagName==='TR'&&/LG Test TV/.test(n.text()))[0].dispatch('click'); await tick(20);
  const remote=byId['#irdb-remote'];
  check('remote card shows its buttons', ['Power','Vol_up','Short_raw','AC_long','Held_raw'].every(b=>btnByText(remote,new RegExp('^'+b+'$')).length===1));
  const power=btnByText(remote,/^Power$/)[0];
  check('Power is highlighted', /btn-primary/.test(power.attributes.class||power.className));
  const long=btnByText(remote,/^AC_long$/)[0];
  check('over-long raw button is disabled with a reason', long.isDisabled() && /too long/.test(long.attributes.title||long.title||''));
  check('greyed-out explanation shown', /too long for the Nano’s 512-byte link/.test(remote.text()));

  const held=btnByText(remote,/^Held_raw$/)[0];
  check('frame+repeats raw is enabled, tooltip says repeats dropped', !held.isDisabled() && /30 repeats dropped/.test(held.attributes.title||''));
  power.click(); await tick(); btnByText(remote,/^Short_raw$/)[0].click(); await tick(); long.click(); await tick();
  check('Power sent as NEC 0x20DF10EF/32', sent[0] && sent[0].k==='code' && sent[0].protocol==='nec' && sent[0].data==='20DF10EF' && sent[0].bits===32);
  check('short raw sent with all its timings', sent[1] && sent[1].k==='raw' && sent[1].khz===38 && sent[1].n===SHORT.length);
  check('disabled long raw never reached the device', sent.length===2);
  held.click(); await tick();
  check('frame+repeats raw sent as its 67-edge first frame', sent.length===3 && sent[2].k==='raw' && sent[2].n===67);
  check('status line confirms the send', /Sent “Held_raw”/.test(byId['#irdb-status'].text()));
  

  // save to the Infrared panel library
  btnByText(remote,/^Save$/)[0].click(); await tick();
  const lib=JSON.parse(store.get('ishark.ir.remotes')||'[]');
  check('saved to the IR remote library', lib.length===1 && lib[0].source==='irdb:lg01' && lib[0].buttons.length===5 && lib[0].name==='LG Test TV');
  check('Save button flips to Saved', btnByText(byId['#irdb-remote'],/^Saved$/).length===1);
  btnByText(byId['#irdb-remote'],/^Saved$/)[0].dispatch('click'); await tick();
  check('no duplicate save', JSON.parse(store.get('ishark.ir.remotes')).length===1);

  input.value='big ac'; input.dispatch('input'); await tick(160);
  check('all-unsendable search explains instead of "no match"', /none have buttons the Nano can send/.test(byId['#irdb-results'].text()) && /Show them/.test(byId['#irdb-results'].text()));
  // Enter opens the top hit; Samsung32 sends the canonical code
  input.value='samsung'; input.dispatch('keydown',{key:'Enter'}); await tick(30);
  btnByText(byId['#irdb-remote'],/^Power$/)[0].click(); await tick();
  const s=sent.at(-1);
  check('Enter opened Samsung; Power sent as 0xE0E040BF', s.protocol==='samsung' && s.data==='E0E040BF' && s.bits===32);

  // RCA button is blocked, NEC sibling works
  input.value='boulanger'; input.dispatch('keydown',{key:'Enter'}); await tick(30);
  const r=byId['#irdb-remote'];
  const rca=btnByText(r,/^Power$/)[0];
  check('RCA button disabled (unsupported protocol)', rca.isDisabled() && /RCA/.test(rca.attributes.title||''));
  const before=sent.length; rca.click(); btnByText(r,/^Mute$/)[0].click(); await tick();
  check('only the NEC Mute went out', sent.length===before+1 && sent.at(-1).data==='20DF906F');
  panel.unmount();
}catch(e){err=e;}
if(err){console.log('THREW:',err.stack.split('\n').slice(0,6).join('\n'));process.exit(2);}

// fallback when the mirror has no database (fresh module instance = empty cache)
serveIndex=false;
const panel2=(await import('../app/js/panels/irdb.js?nodb')).default;
const root2=new Node('div');
await panel2.mount(root2,ctx);
check('no-database fallback explains + links to dzaz.tech', /isn’t available here/.test(root2.text()) && root2.find(n=>n.tagName==='A'&&/dzaz\.tech\/blesnc2\/#irdb/.test(n.href||n.attributes.href||'')).length===1);
panel2.unmount();

const ok=checks.every(([,v])=>v);
console.log(ok?`\nPASS — IR Remote DB: search, open, send exact codes, block unsendable, save, fallback (${checks.length} checks).`:'\nFAIL');
process.exit(ok?0:1);
