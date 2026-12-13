import {syncGlassWorker,glassRevision} from '../../data/glass.ts';
import type { ScanEvaluator, ScanMetric } from '../../analysis/connected-requirements';
import type { MeridionalScanRequest } from '../../analysis/meridional-camera-scan';

type Progress=(done:number,total:number)=>void;
type Job={worker:Worker; result:Promise<ScanMetric[]>; listeners:Set<Progress>; last?:[number,number]};
const pending=new Map<string,Job>();
const recent=new Map<string,ScanMetric[]>();
function start(key:string,request:MeridionalScanRequest):Job {
  const worker=new Worker(new URL('./meridional-camera-scan-worker.ts',import.meta.url),{type:'module'});
  const listeners=new Set<Progress>();
  const result=new Promise<ScanMetric[]>((resolve,reject)=>{
    worker.onerror=event=>reject(Error(event.message));
    worker.onmessage=({data})=>{
      if(data.type==='progress'){
        job.last=[data.done,data.total];
        listeners.forEach(fn=>fn(data.done,data.total));
      }else if(data.type==='result') resolve(data.result);
      else reject(Error(data.message));
    };
    syncGlassWorker(worker); worker.postMessage({metrics:request});
  }).then(values=>{
    recent.set(key,values);
    if(recent.size>4) recent.delete(recent.keys().next().value!);
    return values;
  }).finally(()=>{
    worker.terminate();
    if(pending.get(key)===job) pending.delete(key);
  });
  const job:Job={worker,result,listeners};
  pending.set(key,job);
  return job;
}

export function scanInWorker(progress?:Progress,signal?:AbortSignal):ScanEvaluator {
  return async request=>{
    signal?.throwIfAborted();
    const key=glassRevision()+JSON.stringify(request),saved=recent.get(key);
    if(saved) return saved;
    const job=pending.get(key)??start(key,request);
    const notify:Progress=(done,total)=>progress?.(done,total);
    job.listeners.add(notify);
    if(job.last) notify(...job.last);
    return new Promise<ScanMetric[]>((resolve,reject)=>{
      const abort=()=>{
        job.listeners.delete(notify);
        if(!job.listeners.size && pending.get(key)===job){job.worker.terminate();pending.delete(key);}
        reject(Error('計算を中止しました。'));
      };
      signal?.addEventListener('abort',abort,{once:true});
      job.result.then(resolve,reject).finally(()=>{job.listeners.delete(notify);signal?.removeEventListener('abort',abort);});
    });
  };
}
