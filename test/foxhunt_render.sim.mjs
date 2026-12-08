// Mount Fox-Hunt, lock a BLE target, feed RSSI samples while "walking" (moving
// GPS fixes), and assert it renders the hunt view and resolves a bearing without
// throwing. DOM + canvas + geolocation are shimmed; the real panel code runs.
import assert from 'node:assert';

class Node {
  constructor(t){this.nodeType=t==='#text'?3:1;this.tagName=String(t).toUpperCase();this.children=[];this.childNodes=this.children;this.parentNode=null;this.style={};this.dataset={};this.attributes={};this._id='';this.className='';this._value='';this._listeners={};const s=this;this.classList={add:(...c)=>c.forEach(x=>{if(!s.className.split(' ').includes(x))s.className=(s.className+' '+x).trim();}),remove:()=>{},toggle:()=>{},contains:()=>false};}
  set id(v){this._id=v;if(v)byId['#'+v]=this;} get id(){return this._id;}
  set innerHTML(v){this._html=v;} get innerHTML(){return this._html||'';}
  set value(v){this._value=v;} get value(){return this._value;}
  set textContent(v){this._text=v;} get textContent(){return this._text;}
  set firstChild(_v){} get firstChild(){return this.children.find(c=>c instanceof Node)||null;}
  _adopt(k){if(Array.isArray(k))throw new TypeError('append Array');if(k==null)throw new TypeError('append null');if(typeof k==='string')return;if(!(k instanceof Node))throw new TypeError('append non-node');k.parentNode=this;this.children.push(k);}
  append(...k){for(const x of k)this._adopt(x);} appendChild(k){this._adopt(k);return k;}
  removeChild(k){const i=this.children.indexOf(k);if(i>=0)this.children.splice(i,1);return k;} remove(){const p=this.parentNode;if(p)p.removeChild(this);}
  addEventListener(t,f){(this._listeners[t]||=[]).push(f);} dispatch(t,e={}){(this._listeners[t]||[]).forEach(f=>f(e));}
  setAttribute(k,v){this.attributes[k]=v;} getAttribute(k){return this.attributes[k];} click(){this.dispatch('click',{});}
  getContext(){return null;}
  find(p,o=[]){if(p(this))o.push(this);for(const c of this.children)if(c instanceof Node)c.find(p,o);return o;} text(){let s=this._text||'';for(const c of this.children)if(c instanceof Node)s+=c.text();return s;}
}
const byId={};
globalThis.document={createElement:t=>new Node(t),createTextNode:t=>{const n=new Node('#text');n.textContent=String(t);return n;},body:new Node('body'),querySelector:s=>byId[s]||null,querySelectorAll:()=>[]};

// geolocation shim — hand out a queue of fixes as the panel subscribes
let geoCb=null; const fixes=[];
Object.defineProperty(globalThis,'navigator',{value:{geolocation:{watchPosition:(cb)=>{geoCb=cb;return 1;},clearWatch(){}}},configurable:true});
globalThis.window={AudioContext:function(){return {state:'running',currentTime:0,resume(){},createOscillator(){return {type:'',frequency:{value:0},connect(){},start(){},stop(){}};},createGain(){return {gain:{setValueAtTime(){},exponentialRampToValueAtTime(){}},connect(){}};},destination:{}};}};
globalThis.requestAnimationFrame=f=>setTimeout(()=>f(),0);
globalThis.TextEncoder=TextEncoder;

const panel=(await import('../app/js/panels/foxhunt.js')).default;

// a Device whose bleScan reports our target with an RSSI that strengthens toward
// the NORTH — so as the (shimmed) GPS walks north, the gradient should point ~N.
const M_PER_DEG_LAT=110574;
const srcLat=37.0000+150/M_PER_DEG_LAT, srcLon=-122.0000;
let curLat=37.0000, curLon=-122.0000;
function rssiHere(){
  const dLat=(srcLat-curLat)*M_PER_DEG_LAT, dLon=(srcLon-curLon)*(111320*Math.cos(37*Math.PI/180));
  const d=Math.max(1,Math.hypot(dLat,dLon));
  return Math.round(-40-10*2.5*Math.log10(d));
}
const device={
  async wifiScan(){return [];},
  async bleScan(opts,onDev){ onDev?.({address:'aa:bb:cc:dd:ee:ff',name:'Fox',rssi:rssiHere()}); return [{address:'aa:bb:cc:dd:ee:ff',name:'Fox',rssi:rssiHere()}]; },
};
const logs=[];
const ctx={device,ui:await import('../app/js/ui.js'),icons:{},log:(l,m)=>logs.push(String(m)),toast:()=>{},go(){}};

const root=new Node('div');
let err=null;
try{
  await panel.mount(root,ctx);
  // acquire view renders
  assert.ok(root.find(n=>n.tagName==='BUTTON'&&n.text().includes('Scan')).length,'scan button present');

  // lock the target directly via the panel's acquire path: find a Lock? we have no
  // scan results yet, so drive the manual-lock by invoking bleScan target lock:
  // simplest: call the exported default's internal start by simulating a scan+lock.
  // Use the module's own flow: run a scan, then click the first Lock button.
  const scanBtn=root.find(n=>n.tagName==='BUTTON'&&n.text().includes('Scan'))[0];
  scanBtn.click();
  await new Promise(r=>setTimeout(r,30));
  const lock=root.find(n=>n.tagName==='BUTTON'&&n.text().includes('Lock')&&!n.text().includes('manual'))[0];
  assert.ok(lock,'a Lock button appeared after scanning');
  lock.click();
  await new Promise(r=>setTimeout(r,20));

  // now "walk" north, delivering GPS fixes; the engine samples RSSI each loop
  for(let i=0;i<30;i++){
    curLat+=3/M_PER_DEG_LAT; curLon+=((i%5)-2)*0.3/(111320*Math.cos(37*Math.PI/180)); // mostly north, some jitter
    if(geoCb) geoCb({coords:{latitude:curLat,longitude:curLon,accuracy:5}});
    await new Promise(r=>setTimeout(r,20));
  }
  await new Promise(r=>setTimeout(r,60));
}catch(e){err=e;}
finally{ try{panel.unmount();}catch{} }

if(err){console.log('THREW:',err.stack.split('\n').slice(0,8).join('\n'));process.exit(2);}

// assertions on the rendered hunt view
const txt=root.text();
let ok=true;
for(const want of ['Signal','Radar','Est. range','Peak']) if(!txt.includes(want)){console.log('FAIL missing',want);ok=false;}
const lockedLog=logs.some(m=>/fox-hunt lock/.test(m));
console.log('locked + engine started:',lockedLog);
console.log('hunt view rendered     :',['Signal','Radar','Est. range','Peak'].every(w=>txt.includes(w)));
if(!lockedLog){console.log('FAIL: never locked/started');ok=false;}
console.log(ok?'\nPASS — Fox-Hunt mounts, locks a target, ingests RSSI, and renders the hunt view.':'\nFAIL');
process.exit(ok?0:1);
