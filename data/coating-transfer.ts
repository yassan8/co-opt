// co-film exports a self-contained filmSpectrum operation. Its samples
// describe the reference coupon; its layers are ordered from incidence.
// No material catalog, file name, process or authoring project is required.
import {z} from 'zod';

const index=z.number().positive().max(1000),loss=z.number().min(0).max(1000);
const nm=z.number().min(0.01).max(1e8),thickness=z.number().min(0).max(1e7);
const name=z.string().max(1024).default('');
const layer=z.strictObject({name,n:index,k:loss.default(0),thicknessNm:thickness,
  dispersion:z.array(z.tuple([nm,index,loss])).max(4096).default([]),
  variable:z.boolean().default(false),minNm:thickness.default(0),maxNm:thickness.default(5000)});
const transfer=z.strictObject({
  op:z.literal('filmSpectrum'),version:z.literal(1).optional(),
  film:z.strictObject({name,layers:z.array(layer).max(128)}),
  samples:z.array(z.strictObject({wavelengthNm:nm,angleDeg:z.number().min(0).lt(90).default(0),
    nIn:index.default(1),nOut:index,kOut:loss.default(0)})).min(1).max(8192)
});
export type FilmTransfer=z.infer<typeof transfer>;
export function readFilmTransfer(value:unknown):FilmTransfer {
  if(!value||typeof value!=='object'||!('op' in value)||value.op!=='filmSpectrum')
    throw Error('co-film の「co-opt 用」JSONを選択してください。 / Export the co-opt JSON from co-film (filmSpectrum).');
  const parsed=transfer.safeParse(value);
  if(!parsed.success){
    const item=parsed.error.issues[0];
    throw Error('co-film · '+item.path.join('.')+' · '+item.message);
  }
  for(const [i,l] of parsed.data.film.layers.entries()){
    if(l.variable&&!(l.minNm<l.maxNm&&l.thicknessNm>=l.minNm&&l.thicknessNm<=l.maxNm))
      throw Error('co-film · '+(i+1)+' · min_nm ≤ d_nm ≤ max_nm');
    if(l.dispersion.some(([w],j)=>j>0&&w<=l.dispersion[j-1][0]))
      throw Error('co-film · '+(i+1)+' · 分散表は波長の昇順 / Expected increasing wavelengths');
  }
  return parsed.data;
}

function substrate(samples:FilmTransfer['samples']){
  const table=new Map<number,[number,number,number]>();
  for(const {wavelengthNm:w,nOut:n,kOut:k} of samples){
    const known=table.get(w);
    if(known&&(known[1]!==n||known[2]!==k))
      throw Error('co-film · '+w+' nm · 基板定数が不一致 / Inconsistent substrate');
    table.set(w,[w,n,k]);
  }
  const dispersion=Array.from(table.values()).sort((a,b)=>a[0]-b[0]);
  const [,n,k]=dispersion[0];
  if(dispersion.every(([,a,b])=>a===n&&b===k))return {n,k};
  if(dispersion.length>4096)throw Error('co-film · 基板の波長は4096点まで / At most 4096 substrate wavelengths');
  return {n,k,dispersion};
}

export function transferredStack(input:FilmTransfer,reflective:boolean,reverse:boolean){
  const {name,layers}=structuredClone(input.film);
  if(reverse)layers.reverse();
  // A transmitting face always uses the current lens media. A mirror's
  // backing is not a propagating medium in the sequential prescription.
  return {name,layers,...(reflective?{backing:substrate(input.samples)}:{})};
}

export function replaceStack(current:Record<string,any>|null|undefined,film:Record<string,any>){
  const result:Record<string,any>={...current,film};
  // The previous coating's joint-fit opt-in cannot apply to new layers.
  if(Array.isArray(result.fit)){
    result.fit=result.fit.filter((key:string)=>key!=='coating');
    if(!result.fit.length)delete result.fit;
  }
  return result;
}
export const onLensSamples=(input:FilmTransfer)=>input.samples.map(({wavelengthNm,angleDeg})=>({wavelengthNm,angleDeg}));

// The exchange file contains the selected stack and surrounding media only.
// In particular, keep no references to the substrate glass catalog or lens.
type RecordLike=Record<string,any>;
export function coatingGrid(settings:RecordLike={},film:RecordLike={}){
  const {start=400,end=700,count=121,angle=0}=settings;
  if(!(Number.isFinite(start)&&Number.isFinite(end)&&start>0&&end>=start&&
     Number.isInteger(count)&&count>=1&&count<=2049&&Number.isFinite(angle)&&angle>=0&&angle<90))
    throw Error('co-film · 波長範囲、点数、入射角を確認 / Check the wavelength range, count and angle');
  const wavelengths=new Set<number>([start,end]);
  for(let i=1;i<count-1;i++)wavelengths.add(start+(end-start)*i/(count-1));
  // Keep the original knots of a tabulated mirror substrate. Otherwise
  // resampling could silently shift a narrow spectral feature.
  for(const [w] of film.backing?.dispersion??[])if(w>start&&w<end)wavelengths.add(w);
  if(wavelengths.size>4096)throw Error('co-film · 基板分散を含め4096点まで / At most 4096 points including substrate data');
  return [...wavelengths].sort((a,b)=>a-b).map(wavelengthNm=>({wavelengthNm,angleDeg:angle}));
}

export function exportFilmTransfer(film:RecordLike|undefined,lines:RecordLike[],mirror:boolean,reverse:boolean){
  if(mirror&&reverse)throw Error('co-film · 反射面の入射側は固定 / Do not reverse the mirror backing');
  if(!lines.length||lines.some(r=>![r.nIn,r.nOut,r.kOut].every(Number.isFinite)))
    throw Error('co-film · 媒質の情報が必要です / Missing optical media');
  if(reverse&&lines.some(r=>r.kOut!==0))throw Error('co-film · 吸収のある入射媒質 / Absorbing incident medium');
  const samples=lines.map(({wavelengthNm,angleDeg,nIn,nOut,kOut})=>reverse
    ?{wavelengthNm,angleDeg,nIn:nOut,nOut:nIn,kOut:0}:{wavelengthNm,angleDeg,nIn,nOut,kOut});
  // co-film has a single external (real) ambient index. Never reduce an
  // incident dispersion table to a constant or send the wrong side.
  if(samples.some(r=>r.nIn!==samples[0].nIn))
    throw Error('co-film · 入射側は波長に対して一定の屈折率が必要です。裏面では逆順を選択 / Require a constant incident index. For the rear face, reverse the order (--reverse).');
  const layers=(film?.layers??[]).map((l:RecordLike)=>{
    const {name,n,k,thicknessNm,dispersion,variable,minNm,maxNm}=l;
    return {name,n,k,thicknessNm,dispersion,variable,minNm,maxNm};
  });
  if(reverse)layers.reverse();
  return readFilmTransfer({op:'filmSpectrum',film:{name:film?.name,layers},samples});
}
