import type {Configuration} from '../data/table-configuration';
import {resolveOptalixLayout} from '../import-export/optalix-interferometer';
import {compileSubsystemPaths} from './subsystem-interferometer';
import {interferometerIndex,interferometerFace} from './interferometer-prescription-trace';
import {interpolateSpectrum} from './broadband-spectrum';
import {invokeSurfaceSync} from '../src/analysis/surface-kernel.mjs';
import {usedRequirementKernel} from '../rust-wasm/ts/requirement-kernels';

export type PhaseRow={operand:string;param1?:string;param2?:unknown;param3?:unknown;param4?:unknown;param5?:unknown};
type XY=[number,number];
export type PhaseSample={
  nm:number;phase:number;propagation:number;grating:number;measurementMm:number;referenceMm:number;
  measurementGrating:number;referenceGrating:number;pupilM:XY;pupilR:XY;cameraM:XY;cameraR:XY;weight:number;
};
type Band={values:PhaseSample[];pv:number;rms:number;mean:number;difference:number};
export type Spectrum=Band & {measurement:string;reference:string;detector:XY;sourceWeighted:boolean;value:number;backend:string};
const optional=(v:unknown,d:number)=>v==null||String(v).trim()===''?d:Number(v);

function parameters(row:PhaseRow){
  const single=row.operand==='PHASE_DIFF';
  const a=Number(row.param2),b=optional(row.param3,single?0:NaN);
  const count=single?(b===0?1:2):optional(row.param4,101);
  if(![a,b].every(Number.isFinite)||a<=0||b<0||(!single&&b<=a))
    throw Error('波長をnmで指定してください。帯域は開始 < 終了です。 / Check wavelengths in nm.');
  if(!single&&(!Number.isInteger(count)||count<2||count>2049))throw Error('波長点数は2〜2049の整数です。 / Use 2 to 2049 samples.');
  const detectorMm:XY=[single?optional(row.param4,0):0,optional(row.param5,0)];
  if(!detectorMm.every(Number.isFinite))throw Error('検出位置をmmで指定してください。 / Check detector coordinates.');
  const wavelengthNm=single?(b>0?[a,b]:[a]):Array.from({length:count},(_,i)=>i===count-1?b:a+(b-a)*i/(count-1));
  return {wavelengthNm,detectorMm};
}

function bandWeights(config:Configuration,wavelengthNm:number[],optional=false){
  const spec=config.importedSourceSpectrum;
  return wavelengthNm.map((nm,k)=>{
    const w=spec?.length?interpolateSpectrum(spec,nm,p=>p.powerWPerNm,NaN):1;
    if(!Number.isFinite(w)||w<0){
      if(optional)return NaN;
      throw Error(`${nm} nm / 分光強度が未定義です。 Missing spectral weight.`);
    }
    return w*(k===0||k===wavelengthNm.length-1?.5:1);
  });
}

export function phaseRequest(config:Configuration,row:PhaseRow){
  const paths=compileSubsystemPaths(config,true);
  const exclusive=paths.map((p,i)=>p.groupIds.filter(id=>!paths[1-i].groupIds.includes(id)));
  const name=(id:string)=>config.opticalSubsystems.find(g=>g.id===id)?.name??id;
  const anchor=String(row.param1??'').trim();
  // The positive arm is selected explicitly, or follows the first outgoing
  // connection at the splitter. Do not infer sign from a translated label.
  const positive=anchor?exclusive.findIndex(ids=>ids.some(id=>id===anchor||name(id)===anchor)):0;
  if(positive<0)throw Error('共通部を除く測定側の光学系を選択してください。 / Choose one arm after the splitter.');
  const order=[positive,1-positive];
  const {wavelengthNm,detectorMm}=parameters(row);
  const materials:string[]=[];
  const arms=order.map(i=>resolveOptalixLayout(paths[i].route).map(s=>{
    const f=interferometerFace(s);
    let medium=materials.indexOf(f.material);
    if(medium<0)medium=materials.push(f.material)-1;
    const half=[f.semix,f.semiy].map(v=>{
      if(!(v>0))throw Error('S'+s.id+' / Invalid clear aperture');
      return v===Infinity?null:v;
    });
    const grooves=[Number(s.fields.get('GRX')?.[0]??0),f.grooveDensity].map(x=>x*f.order);
    if(!Number.isInteger(f.order))throw Error('S'+s.id+' / Invalid diffraction order');
    return {frame:f.frame.toArray(),curvature:[f.curvatureX,f.curvatureY],rectangular:f.rectangular,
      half,medium,mirror:f.mirror,grooves};
  }));
  const n=interferometerIndex(config.scanAirIndex??config.interferometerPrescription?.airIndex);
  const indices=wavelengthNm.map(nm=>materials.map(m=>{
    const v=n(m,nm);
    if(!(v>0&&Number.isFinite(v)))throw Error(`${nm} nm / ${m} / 屈折率がありません。 Missing index.`);
    return v;
  }));
  const rms=row.operand==='PHASE_RMS';
  const sourceWeighted=rms&&!!config.importedSourceSpectrum?.length;
  const weights=rms?bandWeights(config,wavelengthNm):wavelengthNm.map(()=>1);
  const [measurement,reference]=order.map(i=>exclusive[i].map(name).join(' → '));
  return {measurement,reference,sourceWeighted,request:{version:1,op:'phaseSpectrum',arms,wavelengthNm,indices,weights,detectorMm}};
}

export function calculatePhase(config:Configuration,row:PhaseRow,kernel:any):Spectrum{
  const {measurement,reference,sourceWeighted,request}=phaseRequest(config,row);
  const {backend,result}=invokeSurfaceSync(request,kernel) as {backend:string;result:Band};
  const value=row.operand==='PHASE_DIFF'?result.difference:row.operand==='PHASE_PV'?result.pv:result.rms;
  if(!Number.isFinite(value))throw Error('Invalid spectral phase.');
  usedRequirementKernel(row.operand);
  return {...result,value,backend,measurement,reference,sourceWeighted,detector:request.detectorMm};
}

// The cache belongs to one resolved configuration at one optimizer point.
// For the same arm, detector and wavelength grid, the weights affect RMS
// only. PV still includes all wavelengths, even if their power is zero.
export function phaseMerit(config:Configuration,row:PhaseRow,kernel:any,cache:Map<string,number>){
  const single=row.operand==='PHASE_DIFF';
  const key=JSON.stringify([row.param1,row.param2,row.param3,row.param4,row.param5]
    .map(v=>String(v??'').trim()));
  const wanted=row.operand+key;
  if(!cache.has(wanted)){
    const {request}=phaseRequest(config,row);
    let haveRms=row.operand==='PHASE_RMS';
    if(row.operand==='PHASE_PV'){
      const weights=bandWeights(config,request.wavelengthNm,true);
      const total=weights.reduce((a,b)=>a+b,0);
      if(total>0&&Number.isFinite(total)){
        request.weights=weights;
        haveRms=true;
      }
    }
    const {result}=invokeSurfaceSync({...request,summaryOnly:true},kernel) as {result:Band};
    usedRequirementKernel('phaseSpectrum');
    if(single)cache.set(wanted,result.difference);
    else {
      cache.set('PHASE_PV'+key,result.pv);
      if(haveRms)cache.set('PHASE_RMS'+key,result.rms);
    }
  }
  const value=cache.get(wanted);
  if(value==null||!Number.isFinite(value))throw Error('Invalid spectral phase.');
  usedRequirementKernel(row.operand);
  return value;
}

export function phaseCsv(s:Spectrum){
  const head='wavelength_nm,phase_cycles,propagation_cycles,grating_cycles,measurement_opl_mm,reference_opl_mm,measurement_grating_cycles,reference_grating_cycles,measurement_pupil_x_mm,measurement_pupil_y_mm,reference_pupil_x_mm,reference_pupil_y_mm,measurement_x_mm,measurement_y_mm,reference_x_mm,reference_y_mm,weight';
  return [head,...s.values.map(p=>[p.nm,p.phase,p.propagation,p.grating,p.measurementMm,p.referenceMm,
    p.measurementGrating,p.referenceGrating,...p.pupilM,...p.pupilR,...p.cameraM,...p.cameraR,p.weight].join(','))].join('\r\n')+'\r\n';
}
