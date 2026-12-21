import { shortPacket } from './optical-slot';
import { nativeOperandPackets } from './optimizer-packets';
import { noteHostCall } from './kernel-runtime';
import { currentExecution } from '../../shared/execution';
import { kernelStage } from '../../shared/kernel-observation';
import { nativeSignatures } from './kernel-signatures';

// Legacy callers include synchronous optimizers and Web Workers. Keep these
// calls app-local. Long spectral/field batches use the async Tauri commands.
const writeText=new TextEncoder();
const readText=new TextDecoder();
const root=location.protocol==='tauri:' ? 'cooptkernel://localhost/' :
  (location.protocol==='https:'?'https':'http')+'://cooptkernel.localhost/';
const id=Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
const f64=(v:any)=>v instanceof Float64Array?v:new Float64Array(v);
const arrays:Record<string,(value:any)=>ArrayBufferView>={
  d:f64, D:f64,
  i:v=>v instanceof Int32Array?v:new Int32Array(v),
  u:v=>v instanceof Uint32Array?v:new Uint32Array(v),
  b:v=>v instanceof Uint8Array?v:new Uint8Array(v),
  B:v=>v instanceof Uint8Array?v:new Uint8Array(v),
  s:v=>writeText.encode(String(v)), j:v=>writeText.encode(JSON.stringify(v)),
};

function pack(schema:string, args:any[]) {
  const parts:Array<number|Uint8Array>=[];
  let size=0;
  for(let i=0;i<schema.length;i++) {
    const type=schema[i], v=args[i];
    if(type==='n'||type==='h'){
      parts.push(Number(v));size+=8;
    } else {
      const a=arrays[type](v);
      parts.push(new Uint8Array(a.buffer,a.byteOffset,a.byteLength));
      size+=a.byteLength+4;
    }
  }
  const bytes=new Uint8Array(size), view=new DataView(bytes.buffer);
  let p=0;
  for(const part of parts) {
    if(typeof part==='number') {view.setFloat64(p,part,true);p+=8}
    else {view.setUint32(p,part.byteLength,true);bytes.set(part,p+4);p+=part.byteLength+4}
  }
  return bytes;
}

function decodeBase64(encoded:string) {
  let bytes:Uint8Array;
  const base64=(Uint8Array as any).fromBase64;
  if(base64)bytes=base64.call(Uint8Array,encoded);
  else {
    const binary=atob(encoded);
    bytes=new Uint8Array(binary.length);
    for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
  }
  return bytes;
}

function unpack(bytes:Uint8Array) {
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const values:any[]=[];
  let workers=0;
  let accelerator: 'cuda-cufft' | 'cubecl-cuda' | undefined;
  for(let p=0;p<bytes.length;){
    const tag=view.getUint32(p,true), size=view.getUint32(p+4,true);p+=8;
    if(size>bytes.byteLength-p)throw Error('Truncated native result');
    const start=p+bytes.byteOffset;
    switch(tag){
      case 0: values.push(undefined);break;
      case 1: values.push(view.getFloat64(p,true));break;
      case 2: values.push(!!bytes[p]);break;
      case 3: values.push(readText.decode(bytes.subarray(p,p+size)));break;
      case 4: values.push(JSON.parse(readText.decode(bytes.subarray(p,p+size))));break;
      case 5: values.push(new Float64Array(bytes.buffer,start,size/8));break;
      case 6: values.push(bytes.subarray(p,p+size));break;
      case 7: values.push(new Float32Array(bytes.buffer,start,size/4));break;
      case 8: workers=view.getUint32(p,true);break;
      case 9: {
        const name=readText.decode(bytes.subarray(p,p+size));
        if (name!=='cuda-cufft' && name!=='cubecl-cuda') throw Error('Unknown accelerator');
        accelerator=name;
        break;
      }
      default: throw Error('Unknown native result type');
    }
    p+=Math.ceil(size/8)*8;
  }
  return { values, workers, accelerator };
}

function invokeKernel(name:string,args:any[]) {
  const schema=nativeSignatures[name];
  const input=pack(schema,args);
  const cache = nativeOperandPackets(name);
  const previous=cache?.get(name,input);
  if (previous) return finishKernel(name, schema, args, previous, currentExecution(), true);
  let reply=shortPacket(name,input,args);
  if(!reply){
    const request=new XMLHttpRequest();
    request.open('POST',root+id+'/'+name,false);
    request.send(input);
    if(request.status!==200)throw Error(name+': '+request.status+' '+request.responseText.slice(0,250));
    reply=decodeBase64(request.responseText);
  }
  const result = finishKernel(name, schema, args, reply);
  cache?.remember(name, input, reply, result);
  return result;
}

// Long interactive jobs are submitted from the trusted WebView. WKWebView
// does not always propagate its custom origin to module workers. The same
// binary schema and host session work without loading a Web worker or WASM.
export async function invokeHostJob(name: string, ...args: any[]) {
  const schema = nativeSignatures[name];
  if (!schema) throw Error('Unavailable native operation: '+name);
  const input = pack(schema, args);
  const owner = currentExecution();
  const reply = await new Promise<Uint8Array>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('POST', root+id+'/'+name, true);
    request.onerror = request.onabort = () => reject(Error(name+': native host unavailable'));
    request.onload = () => {
      try {
        if (request.status !== 200) throw Error(name+': '+request.status+' '+request.responseText.slice(0,250));
        resolve(decodeBase64(request.responseText));
      } catch (e) { reject(e); }
    };
    request.send(input);
  });
  return finishKernel(name, schema, args, reply, owner);
}

function finishKernel(name: string, schema: string, args: any[], reply: Uint8Array, owner=currentExecution(), reused=false) {
  const {values:results,workers,accelerator}=unpack(reply);
  if (!reused) noteHostCall();
  let output=results[0], pos=1;
  for(let i=0;i<schema.length;i++)if(schema[i]==='D'||schema[i]==='B')args[i].set(results[pos++]);
  if(name.startsWith('fft_2d_'))output={real:output,imag:results[1],meta:{backend:'native-rust-fft'}};
  if(name==='GhostAccumulator.snapshot'||name==='trace_ghosts')output.map=Float32Array.from(output.map);
  if(output?.backend)output.backend=String(output.backend).replace(/^(?:web-|tauri-)?rust-wasm/,'native-rust');
  if (typeof output?.message === 'string' && !output.error && output.ok !== false) {
    output.message = output.message.replace(/\b(?:Web Rust\/WASM|Rust-WASM(?: native)?|web-wasm)\b/g, 'Native Rust');
  }
  const stage=kernelStage(name);
  if(!reused && stage && (workers>0||output!=null) && output!==false && !output?.error && output?.ok!==false){
    owner?.add({stage,engine:'native-rust',accelerator,rayonWorkersObserved:Math.max(workers,Number(output?.rayonWorkersObserved)||0)});
  }
  return output;
}

const finalizer=typeof FinalizationRegistry==='function'?new FinalizationRegistry<number>(key=>{
  try{invokeKernel('release',[key])}catch{/* WebView closed. */ }
}):null;
function nativeClass(group:string) {
  class Job {
    key:number;
    constructor(...args:any[]) {
      this.key=invokeKernel(group+'.new',args);
      finalizer?.register(this,this.key,this);
    }
    free() {
      if(this.key) {
        invokeKernel('release',[this.key]);
        finalizer?.unregister(this);
        this.key=0;
      }
    }
  }
  for(const [name,types] of Object.entries(nativeSignatures)) {
    if(!name.startsWith(group+'.')||name.endsWith('.new'))continue;
    const local=types.startsWith('h');
    Object.defineProperty(local?Job.prototype:Job,name.split('.')[1],{
      value:function(this:Job,...args:any[]){
        if(local && !this.key)throw Error('Kernel job already released');
        return invokeKernel(name,local?[this.key,...args]:args);
      },
    });
  }
  return Job;
}

// Preserve tile boundaries and the position-dependent PSF. Only group
// transfers, never blend or resize the individual kernels.
class NativeDetector extends nativeClass('DetectorConvolution') {
  private pending:Uint8Array[]=[];
  private bytes=0;
  queueTile(...args:any[]) {
    const packet=pack('nnnnddd',args);
    if(this.bytes+packet.byteLength>2*1024*1024 || this.pending.length>=96)this.flush();
    this.pending.push(packet);
    this.bytes+=packet.byteLength;
  }
  flush() {
    if(!this.pending.length)return;
    const strip=new Uint8Array(this.bytes);
    let offset=0;
    for(const packet of this.pending){strip.set(packet,offset);offset+=packet.byteLength;}
    const done=invokeKernel('DetectorConvolution.strip',[this.key,strip]);
    if(done!==this.pending.length)throw Error('Incomplete detector strip');
    this.pending=[];
    this.bytes=0;
  }
}

export const nativeModule:Record<string,any>={
  native:true,
  default:async()=>undefined,
  DetectorConvolution:NativeDetector,
  GhostAccumulator:nativeClass('GhostAccumulator'),
  Slsqp:nativeClass('Slsqp'),
  OptimizerLoop:nativeClass('OptimizerLoop'),
  EscapeSearch:nativeClass('EscapeSearch'),
};
for(const name of Object.keys(nativeSignatures)) {
  if(!name.includes('.')&&name!=='release')nativeModule[name]=(...args:any[])=>invokeKernel(name,args);
}
