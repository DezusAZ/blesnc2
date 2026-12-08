// Mount Watchlist with a seeded rule, start scanning, feed a matching device that
// is near, and assert it alerts (toast) + shows NEAR; a non-matching device does
// not. Also checks the "add from scan" list excludes the already-watched address.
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
store.set('blesnc2_watchlist_v1', JSON.stringify([{ id:'w1', label:'Stalker tag', matchType:'mac', matchValue:'e2:aa:bb:cc:dd:ee', rssiThreshold:-100, alertOn:true, category:'suspicious', createdAt:1 }]));

const panel=(await import('../app/js/panels/watch.js')).default;

let onDev=null; const toasts=[];
const device={ async bleScan(o,cb){onDev=cb;return[];}, async stopTask(){} };
const ctx={device,log:()=>{},toast:(m)=>toasts.push(m)};

const root=new Node('div');
let err=null;
try{
  await panel.mount(root,ctx);
  // seeded rule shows up
  assert.ok(byId['#watch-list'] && /Stalker tag/.test(byId['#watch-list'].text()), 'seeded rule listed');
  root.find(n=>n.tagName==='BUTTON'&&/Start watching/.test(n.text()))[0].click();
  await new Promise(r=>setTimeout(r,20));
  assert.ok(onDev,'scan callback registered');
  onDev({ address:'e2:aa:bb:cc:dd:ee', rssi:-60, name:'tag' });   // matches + near
  onDev({ address:'11:22:33:44:55:66', rssi:-50, name:'Random' }); // no match
  await new Promise(r=>setTimeout(r,40));
}catch(e){err=e;}
if(err){console.log('THREW:',err.stack.split('\n').slice(0,6).join('\n'));process.exit(2);}

const listTxt=byId['#watch-list']?byId['#watch-list'].text():'';
const recentTxt=byId['#watch-recent']?byId['#watch-recent'].text():'';
console.log('alert toast fired :',toasts.some(t=>/Stalker tag is near/.test(t)));
console.log('row shows NEAR    :',/NEAR/.test(listTxt));
console.log('exactly one alert :',toasts.filter(t=>/is near/.test(t)).length===1);
console.log('recent lists other:',/11:22:33:44:55:66/.test(recentTxt));
console.log('recent hides watched:',!/e2:aa:bb:cc:dd:ee/.test(recentTxt));

const ok = toasts.some(t=>/Stalker tag is near/.test(t))
  && /NEAR/.test(listTxt)
  && toasts.filter(t=>/is near/.test(t)).length===1
  && /11:22:33:44:55:66/.test(recentTxt)
  && !/e2:aa:bb:cc:dd:ee/.test(recentTxt);
panel.unmount();
console.log(ok?'\nPASS — Watchlist alerts on a near watched device, ignores others, and curates the add list.':'\nFAIL');
process.exit(ok?0:1);
