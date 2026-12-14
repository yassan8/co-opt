import { diagrams, type DiagramMetric, type DiagramResult } from '../../data/curve-operand-definitions';
import { requirementWasm, usedRequirementKernel } from './requirement-kernels';
import { preloadRustRayTracingWasm } from './raytracing/rust-raytracing-wasm';

export type DiagramInput = {key:DiagramMetric; samples:Float64Array; wavelength:number; coordinate:number};

export async function diagramResult({key,samples,wavelength,coordinate}:DiagramInput):Promise<DiagramResult>{
  const kernel=(requirementWasm() ?? await preloadRustRayTracingWasm())?.requirement_curve;
  if(!kernel)throw Error('The real-ray diagram kernel is unavailable.');
  const values=kernel(samples,diagrams[key].mode,coordinate);
  if(!values || values.length<5)throw Error('Not enough real rays for this diagram.');
  const points:Array<[number,number]>=[];
  for(let i=1;i+1<values.length;i+=2)points.push([values[i],values[i+1]]);
  usedRequirementKernel(key);
  return {coordinate,value:values[0],points,wavelength,at:point=>kernel(samples,diagrams[key].mode,point)[0]??NaN};
}

// Preserve gaps. Number(null) and Number('') would put a failed ray on the axis.
export function packCurve(rows:any[],x:string,y:string,z?:string){
  const samples=new Float64Array(rows.length*3);
  const number=(v:unknown)=>typeof v==='number' && Number.isFinite(v)?v:NaN;
  rows.forEach((r,i)=>{
    samples[i*3]=number(r?.[x]);
    samples[i*3+1]=number(r?.[y]);
    if(z)samples[i*3+2]=number(r?.[z]);
  });
  return samples;
}
