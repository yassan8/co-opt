import {physicalMetrics,type PhysicalMetric} from '../../data/physical-operands';
import {primaryWavelengthNm,resolvePhysicalRequest,supportsWaveImage} from './surface-model.mjs';
import {runSerialized,serialize} from './surface-kernel.mjs';

type RecordData=Record<string,any>;
const cache=new WeakMap<object,Map<string,RecordData>>();
const numeric=(s:unknown)=>{
  if(s==null||String(s).trim()==='')return undefined;
  const v=Number(s);
  if(!Number.isFinite(v))throw Error('Invalid physical optics parameter / 数値を確認してください');
  return v;
};
function unavailable(key:PhysicalMetric,reason:string):never {
  const diagnostic={code:'PHYSICAL_METRIC_UNAVAILABLE',message:reason};
  throw Object.assign(Error(key+' / '+reason),{diagnostic});
}
export function physicalMerit(owner:object,key:PhysicalMetric,row:RecordData,source:{config:RecordData,rows:RecordData[]},
    lookup:Function,kernel:unknown){
  const {kind,path}=physicalMetrics[key];
  const nm=numeric(row.param1),arg=numeric(row.param2),third=numeric(row.param3);
  const settings=source.config.physicalOptics??{};
  const face=kind==='film'||kind==='order';
  if(nm!=null&&nm<=0)throw Error('Wavelength must be positive (nm)');
  let conditions:RecordData;
  if(face){
    const angleDeg=arg??0,surfaceIndex=third,wavelengthNm=nm??primaryWavelengthNm(source.config);
    if(surfaceIndex==null|| !Number.isInteger(surfaceIndex))throw Error('Select a surface / 面を指定してください');
    if(kind==='order' && !source.rows[surfaceIndex]?.physical?.diffraction)
      throw Error('No diffractive relief on S'+surfaceIndex+' / 回折面を指定してください');
    if(kind==='film'&&angleDeg<0)throw Error('Film incidence must be non-negative / 膜の入射角は0°以上です');
    if(Math.abs(angleDeg)>=90)throw Error('Angle must be between −90° and 90°');
    conditions=kind==='film'?{op:'filmSpectrum',surfaceIndex,samples:[{wavelengthNm,angleDeg}]}:
      {op:'diffractionOrders',surfaceIndex,wavelengthNm,angleDeg,xyMm:[numeric(row.param4)??0,numeric(row.param5)??0],maxOrder:0};
  }else{
    const mode=settings.emitter?.mode??'pupil';
    if(kind==='pattern'&&mode!=='projection')throw Error('Select pattern projection / パターン投影を選択してください');
    if(kind==='wave'&&!supportsWaveImage(settings.emitter))throw Error('A projection point or a coherent beam is required / 投影点・瞳・平行ビームで指定してください');
    const point=kind==='wave'&&mode==='projection';
    if(arg!=null&&mode!=='pupil'&&!point)throw Error('No field index for this emitter / この光源では視野を空欄にしてください');
    if(arg!=null&&!(Number.isInteger(arg)&&arg>0)) throw Error('Field or pattern point must be a positive integer');
    if(third!=null&&!(Number.isInteger(third)&&third>0)) throw Error('Samples must be a positive integer');
    conditions={op:'physicalTrace',summaryOnly:true,...nm==null?{}:{wavelengthNm:nm},fieldNumber:point?undefined:arg,
      waveMap:kind==='wave'?{...settings.waveMap,engine:'cpu',...point&&arg?{pointNumber:arg}:{}}:null,...third==null?{}:{emitter:{samples:third}}};
  }
  const request=resolvePhysicalRequest(source,conditions,lookup);
  // Share sensor, polarization and projection metrics for an identical trial.
  // The key includes actual poses, glass indices, coating layers, apertures,
  // source, spectrum, sampling, active field, detector and calculation window.
  const signature=serialize(request);
  let recent=cache.get(owner);
  if(!recent){recent=new Map();cache.set(owner,recent);}
  let answer=recent.get(signature);
  if(!answer){
    // The key is already the complete, checked Rust request.
    answer=runSerialized(signature,kernel);
    if(signature.length<=1_000_000){
      if(recent.size>=5)recent.delete(recent.keys().next().value!);
      recent.set(signature,answer);
    }
  }
  const {backend,result}=answer;
  if(kind==='pattern'&&!result.projection?.complete)unavailable(key,'Missing pattern points / 未受光の投影点があります');
  if(result.losses&&Object.keys(result.losses).some(k=>k.startsWith('AIM_FAILED')))
    unavailable(key,'Incomplete stop aiming / 絞りへの照準に失敗しました');
  const entry=kind==='film'?result.samples[0]:kind==='order'?
    result.orders.find((r:RecordData)=>r.order===(request.diffraction.order??1)):result;
  const value=path.split('.').reduce((r,k)=>r?.[k],entry);
  if(!Number.isFinite(value))unavailable(key,entry?.issue??'No measurable value / 受光状態・計算範囲を確認してください');
  return {value:Number(value),backend,rayonWorkersObserved:result.rayonWorkers};
}
