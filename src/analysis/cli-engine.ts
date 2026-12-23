import {currentExecution} from '../shared/execution';

// Only the offline CLI page has this binding. These packets never grant file
// access or run general commands. Web and the Tauri bridge retain their own APIs.
export type CliCall = (packet: Record<string,unknown>) => Promise<any>;

export function cliKernel(): CliCall | undefined {
  if (typeof location==='undefined' || location.origin!=='https://co-opt.invalid') return;
  const binding = (globalThis as any).__cooptNumerics;
  return typeof binding==='function' ? binding : undefined;
}

// Image-height inversion has a warm start. Prepare the fields in the same
// order as the saved-design API, then dispatch the expensive pupil work together.
const preparation = new WeakMap<object,Promise<void>>();
export function prepareScalar<T>(call:object, prepare:()=>Promise<T>) {
  const ready = (preparation.get(call) ?? Promise.resolve()).then(prepare);
  preparation.set(call,ready.then(()=>{},()=>{}));
  return ready;
}

type Item = {request:any, resolve:(value:any)=>void, reject:(reason:unknown)=>void};
const jobs = new WeakMap<CliCall, Item[]>();

// Coalesce a group of independent prepared fields into one host call. Bounds
// limit resident pupil storage even for a 2049 x 2049 input. Never reorder rows.
async function submit(call: CliCall, queue: Item[]) {
  jobs.delete(call);
  try {
    while (queue.length) {
      let count=0, pixels=0;
      for (const {request} of queue) {
        const n=request.gridSize;
        if (count && (count>=64 || pixels+n*n>8_500_000)) break;
        count++;
        pixels+=n*n;
      }
      const rows=queue.slice(0,count);
      const output=await call({op:'opd',requests:rows.map(item=>item.request)});
      if (!Array.isArray(output.results) || output.results.length!==rows.length) throw Error('Incomplete native OPD batch.');
      const valid=output.results.filter((row:any)=>!row.error);
      if (valid.length) {
        const rays=(id:string)=>valid.reduce((sum:number,row:any)=>sum+(row.accelerator===id?row.cudaRays:0),0);
        const cube=rays('cubecl-cuda'),oxide=rays('cuda-oxide');
        currentExecution()?.add({stage:'Wavefront (OPD)',engine:'native-rust',
          accelerator:oxide>0?'cuda-oxide':cube>0?'cubecl-cuda':undefined,rayonWorkersObserved:output.workers});
        const counts=(globalThis as any).__cooptOptimizerProfileContext?.counts;
        if (counts) {
          counts.nativeOpdBatches=(counts.nativeOpdBatches||0)+1;
          if (output.workers) counts.nativeOpdRayonCalls=(counts.nativeOpdRayonCalls||0)+1;
          counts.maxOpdRayonWorkers=Math.max(counts.maxOpdRayonWorkers||0,output.workers);
          counts.cubeclOpdRays=(counts.cubeclOpdRays||0)+cube;
          counts.oxideOpdRays=(counts.oxideOpdRays||0)+oxide;
        }
      }
      rows.forEach(({resolve,reject},i)=>{
        const entry=output.results[i];
        if (entry.error) reject(Error(entry.error));
        else resolve(entry);
      });
      queue.splice(0,count);
    }
  } catch(error) {
    for (const item of queue) item.reject(error);
  }
}

export function scalarOpd(call: CliCall, request: any): Promise<any> {
  return new Promise((resolve,reject)=>{
    let batch=jobs.get(call);
    if (!batch) {
      const current:Item[]=[];
      jobs.set(call,batch=current);
      // A posted message coalesces promise continuations without the browser's
      // nested timeout clamp, and avoids one process crossing per field.
      const {port1,port2}=new MessageChannel();
      port1.onmessage=()=>{
        port1.close();
        port2.close();
        void submit(call,current);
      };
      port2.postMessage(0);
    }
    batch.push({request,resolve,reject});
  });
}

// Batching during the initial and accepted-design checks is as important as
// during finite differences. Only independent adjacent RMS rows are safe to
// precompute. MATH, reporting and constraint scoring retain their table order.
type Measurement = { value?:unknown, opd?:any, error?:unknown };
export function prefetchRmsRows(
  rows:any[], expand:(row:any,index:number)=>any[],
  measure:(input:any,report:(opd:any)=>void)=>Promise<unknown>,
  limit:number, signal?:AbortSignal
) {
  if (limit < 1) return;
  const pending = new Map<number, Measurement[]>();
  const read = async(input:any):Promise<Measurement>=>{
    let opd;
    try {
      const value=await measure(input,meta=>{opd=meta;});
      return {value,opd};
    } catch(error) { return {error}; }
  };
  return async(index:number, inputs:any[])=>{
    const existing = pending.get(index);
    pending.delete(index);
    if (existing?.length===inputs.length) return existing;
    const batch = inputs.slice();
    const ranges = [];
    for (let j=index+1; j<rows.length && batch.length<limit; j++) {
      const row=rows[j];
      if (!row || row.rowType==='memo' || row.enabled===false || Number(row.weight)<=0 ||
          row.configId!==rows[index].configId || !/^OPD_RMS_(?:UM|WAVES)$/.test(row.operand)) break;
      let next;
      try { next=expand(row,j); } catch { break; }
      if (!next.length || batch.length+next.length>limit) break;
      ranges.push({j, start:batch.length, count:next.length});
      batch.push(...next);
    }
    const results:Measurement[]=[];
    for (let i=0; i<batch.length; i+=limit) {
      signal?.throwIfAborted();
      results.push(...await Promise.all(batch.slice(i,i+limit).map(read)));
    }
    for (const {j,start,count} of ranges) pending.set(j,results.slice(start,start+count));
    return results.slice(0,inputs.length);
  };
}

export async function cliSlsqp(call: CliCall, x:number[], bounds:Float64Array, scale:number[], eq:number, limit:number, accuracy:number) {
  const encoded = Array.from(bounds,(v,i)=>{
    if (v===(i%2 ? Infinity : -Infinity)) return null;
    if (!Number.isFinite(v)) throw Error('Invalid SLSQP bound.');
    return v;
  });
  await call({op:'slsqp.start',x:Array.from(x),bounds:encoded,scale:Array.from(scale),eq,limit,accuracy});
  return {
    advance:async (values:Float64Array)=>{
      const reply=await call({op:'slsqp.advance',values:Array.from(values)});
      const counts=(globalThis as any).__cooptOptimizerProfileContext?.counts;
      if (counts) counts.nativeSlsqpSteps=(counts.nativeSlsqpSteps||0)+1;
      return Float64Array.from(reply);
    },
    refine:async (point:Float64Array,values:Float64Array)=>Float64Array.from(await call({op:'slsqp.refine',point:Array.from(point),values:Array.from(values)})),
    free:()=>call({op:'slsqp.free'}),
  };
}
