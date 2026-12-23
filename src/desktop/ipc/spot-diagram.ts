// Compute diagram points in the same pupil order and frame as the saved
// spot-rms operation. Unsupported surfaces and intermediate-plane plots keep
// their explicit launch rays. Only accepted coordinates cross WebView IPC.
import { collectSpotWavelengths, toSpotObjectLabel } from '../../../evaluation/spot-input';
import { isSpotAngle } from '../../../evaluation/spot-aim';
import { getRefractiveIndex } from '../../../raytracing/core/ray-paraxial';
import { readSurfaceAnswer, serialize } from '../../analysis/surface-kernel.mjs';
import { surfaceSpotRequest, usesSurfaceSpot } from '../../analysis/surface-spot.mjs';
import { newShape } from '../../analysis/surface-contract.mjs';
import type { NativeSpotRaytraceRequest, NativeSpotRaytraceResponse, RayBackend } from '../../shared/contracts/optics';
import { currentExecution } from '../../shared/execution';
import { desktopRayBackend } from './ray-backend';
import { invokeOptics } from './optical-invoke';

type Batch = {
  backend: string;
  answers: unknown[];
  kernelMs: number;
  accelerator?: 'cubecl-cuda' | 'cuda-oxide';
  gpuAimedRays: number;
  gpuTracedRays: number;
  rayonWorkersObserved: number;
};
type Label = { label:string; wavelengthUm:number; color:string; objectIndex:number; hasFieldAngle:boolean };

export function readDiagram(batch:Batch, labels:Label[], rayBackend:RayBackend,
    surfaceIndex:number, rayCount:number, wavelengths:number):NativeSpotRaytraceResponse {
  const { answers, backend, accelerator, gpuAimedRays, gpuTracedRays, rayonWorkersObserved }=batch;
  const expected=rayBackend==='cpu' ? undefined : rayBackend==='cubecl' ? 'cubecl-cuda' : 'cuda-oxide';
  if (backend!=='native-rust-surface-spot-rayon' || answers.length!==labels.length || !answers.length ||
      ![gpuAimedRays,gpuTracedRays,rayonWorkersObserved].every(n=>Number.isSafeInteger(n) && n>=0) ||
      gpuTracedRays>gpuAimedRays || gpuAimedRays>rayCount*labels.length ||
      (gpuAimedRays>0 ? !expected || accelerator!==expected : !!accelerator)) {
    throw Error('Inconsistent native diagram response');
  }
  const seriesStats:NativeSpotRaytraceResponse['seriesStats']=[];
  const series=answers.map((item,i)=>{
    const {result}=readSurfaceAnswer(item,backend);
    const {imagePointsUm:xy,spotRmsUm:rmsUm,diameterUm,pointCount,passed}=result;
    if (!Array.isArray(xy) || xy.length!==2*passed || !Number.isInteger(passed) ||
        passed<1 || passed>pointCount || !Number.isInteger(pointCount) || pointCount>rayCount ||
        ![rmsUm,diameterUm].every(v=>Number.isFinite(v) && v>=0)) throw Error('Incomplete spot diagram');
    const points=[];
    for(let j=0;j<xy.length;j+=2) {
      const xUm=xy[j], yUm=xy[j+1];
      if(!Number.isFinite(xUm) || !Number.isFinite(yUm)) throw Error('Non-finite spot intercept');
      points.push({xUm,yUm});
    }
    seriesStats.push({label:labels[i].label,attemptedRays:pointCount,hitRays:passed,
      hitRatePercent:100*passed/pointCount});
    return {...labels[i],points,chiefPointUm:points[0],rmsUm,diameterUm};
  });
  const totalAttemptedRays=seriesStats.reduce((s,x)=>s+x.attemptedRays,0);
  const totalHitRays=seriesStats.reduce((s,x)=>s+x.hitRays,0);
  return {backend,accelerator,rayonWorkersObserved,series,seriesStats,surfaceIndex,
    requestedRays:rayCount,tracedRays:totalAttemptedRays,generatedRays:totalAttemptedRays,
    wavelengthCount:wavelengths,totalAttemptedRays,totalHitRays,
    maxHitRays:Math.max(...seriesStats.map(x=>x.hitRays)),meanHitRatePercent:100*totalHitRays/totalAttemptedRays,
    cudaRays:gpuTracedRays,traceMs:batch.kernelMs,message:'Native Rust spot diagram completed',
    ...(expected && !accelerator ? {fallback:'spot-cpu'} : {})};
}

export async function nativeImageDiagram(payload:NativeSpotRaytraceRequest,wavelengthUm?:number) {
  const {opticalSystemRows:rows,objectRows:fields,sourceRows,surfaceIndex,rayCount=501,pattern='annular',ringCount=10}=payload;
  if (!fields?.length || !sourceRows || surfaceIndex!==rows.length-1 || payload.raySeries ||
      !['annular','grid'].includes(pattern) || rayCount<256 || rayCount>131072 ||
      ringCount<1 || ringCount>64 || rows.some(newShape) || !usesSurfaceSpot(rows,fields) ||
      !rows.every((row:any)=>/^(spherical|standard|plane)$/i.test(row.surfType))) return;
  const wavelengths=collectSpotWavelengths(sourceRows,payload.wavelengthMode,wavelengthUm);
  const n=fields.length*wavelengths.length;
  // A single, bounded request. Larger or unusual fans keep the streaming path.
  if(n>24 || n*rayCount>131072 || n*rayCount<4096) return;
  const rayBackend=await desktopRayBackend();
  if (!rayBackend) return;
  const labels:Label[]=[];
  const requests:string[]=[];
  const owner=currentExecution();
  try {
    fields.forEach((objectRow,objectIndex)=>{
      for(const wave of wavelengths) {
        const q=surfaceSpotRequest(rows,{objectRow,wavelength:wave.wavelengthUm,
          pattern,rayCount,ringCount:pattern==='annular'?ringCount:undefined,targetSurfaceIndex:surfaceIndex},getRefractiveIndex);
        requests.push(serialize(q));
        labels.push({objectIndex,label:toSpotObjectLabel(objectRow,objectIndex)+' '+wave.label,
          hasFieldAngle:isSpotAngle(objectRow),color:wave.color,wavelengthUm:wave.wavelengthUm});
      }
    });
    const raw=await invokeOptics<Batch>('run_spot_diagram_batch',{requests,rayBackend});
    const result=readDiagram(raw,labels,rayBackend,surfaceIndex,rayCount,wavelengths.length);
    owner?.response('Spot tracing',result);
    return result;
  } catch(error) {
    // Never combine points from different launch conventions in one diagram.
    console.warn('Native spot batch unavailable, retrying with explicit ray starts',error);
    return;
  }
}
