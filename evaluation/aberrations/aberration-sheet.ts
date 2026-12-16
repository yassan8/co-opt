import { wavelengthColor } from '../../src/shared/spectral-color.ts';
import { getUiLanguage } from '../../src/shared/ui-language';
import type { Series } from '../../src/shared/chart-raster';

type Row = Record<string, any>;
function limits(data:Series[],dim:'x'|'y',minimum=0) {
  let value=minimum;
  for(const s of data)for(const v of s[dim]||[])if(Number.isFinite(v))value=Math.max(value,Math.abs(v));
  if(!value)return 1;
  const pow=10**Math.floor(Math.log10(value));
  return ([1,1.5,2,2.5,3,4,5,6,7.5,8,10].find(t=>t*pow>=value)??10)*pow;
}
function fieldData(row:Row,index:number,ja:boolean){
  const position=String(row?.__cooptOriginalPosition??row?.position??row?.fieldType??'Angle').toLowerCase();
  const angle=position.includes('angle');
  const x=Number(row?.xHeightAngle??row?.fieldAngle?.x??row?.xFieldAngle??row?.x??0);
  const y=Number(row?.yHeightAngle??row?.fieldAngle?.y??row?.yFieldAngle??row?.y??0);
  const height=position.includes('image');
  const mode=angle?(ja?'画角':'Angle'):height?(ja?'像高':'Image height'):(ja?'物高':'Object height');
  const value=(v:number)=>String(Number(v.toFixed(3)));
  const label=(x?value(x)+', '+value(y):value(y))+(angle?'°':' mm');
  return {mode,label:Number.isFinite(x+y)?label:'#'+(index+1),distance:Math.hypot(x,y)};
}

export function aberrationSheet(options:{
  summary?:Series[]; transverse?:Row; opd?:Row[]; objectRows?:Row[];
  limit?:number; fieldAxis?:string; configName?:string; missingDistortionScale?:boolean;
}){
  const ja=getUiLanguage()==='ja';
  const traces:Series[]=[],legend=new Set<string>();
  const add=(s:Series,nm:number,dash='solid')=>{
    const label=Number(nm.toFixed(1))+' nm';
    const group=nm.toFixed(1);
    traces.push({...s,wavelengthNm:nm,legendLabel:label,legendgroup:group,showlegend:!legend.has(group),
      line:{width:1.6,color:wavelengthColor(nm/1000),dash}});
    legend.add(group);
  };
  const panels:Row[]=[];
  const dim=options.fieldAxis?.includes('Image')?(ja?'像高':'Image height'):options.fieldAxis?.includes('mm')?(ja?'物高':'Object height'):(ja?'画角':'Field');
  const unitY=options.fieldAxis?.includes('mm')?' mm':'°';
  const summary=options.summary;
  if(summary){
    const labels=ja?['球面収差','像面湾曲','歪曲','倍率色収差']:['Spherical aberration','Field curvature','Distortion','Lateral colour'];
    if (options.missingDistortionScale) labels[2]+=ja?'（近軸焦点なし）':' (no paraxial focus)';
    for(let i=0;i<4;i++){
      const axis=i===0?'':String(i+1);
      const set=summary.filter(s=>(s.xaxis||'x')==='x'+axis);
      for(const s of set){
        const wl=Number(s.wavelengthNm);
        add(s,wl,s.branch==='M'?'dash':'solid');
      }
      const limit=limits(set,'x');
      let low=0,high=0;
      for(const s of set)for(const y of s.y)if(Number.isFinite(y)){low=Math.min(low,y);high=Math.max(high,y);}
      panels.push({title:labels[i],dimension:i===0?(ja?'瞳':'Pupil'):dim,verticalUnit:i===0?'':unitY,key:'x'+axis+'/y'+axis,
        unit:i===2?'%':'mm',xr:[-limit,limit],yr:[low,high||1]});
    }
  }
  const data=options.transverse;
  const fans=options.opd?options.opd.flatMap(s=>[s.tangentialPoints,s.sagittalPoints].map((points,column)=>({...s,points,column}))):
    [data?.meridionalData,data?.sagittalData].flatMap((set,column)=>(set||[]).map((s:Row)=>({...s,column})));
  const fields=Array.from(new Set<number>(fans.map((s:Row)=>s.fieldIndex))).map(index=>{
    const first=fans.find((s:Row)=>s.fieldIndex===index)!;
    const source=options.objectRows?.[index]||data?.fieldSettings?.[index]||first.fieldSetting;
    if(!source){
      const match=String(first.fieldLabel).match(/X=([+\-\d.]+)\s*(deg|mm), Y=([+\-\d.]+)/);
      if(match)return {index,...fieldData({position:match[2]==='deg'?'Angle':'Rectangle',x:+match[1],y:+match[3]},index,ja)};
      return {index,mode:ja?'視野':'Field',label:'#'+(index+1),distance:index};
    }
    return {index,...fieldData(source,index,ja)};
  }).sort((a,b)=>b.distance-a.distance || b.index-a.index);
  const start=traces.length;
  const rows=fields.map((f,i)=>{
    const keys:string[]=[];
    for(let column=0;column<2;column++){
      const id=panels.length+i*2+column+1;
      const suffix=id===1?'':String(id);
      keys.push('x'+suffix+'/y'+suffix);
      for(const s of fans.filter((s:Row)=>s.fieldIndex===f.index&&s.column===column)){
        const nm=Number(s.wavelengthUm??s.fieldSetting?.wavelengthUm)*1000;
        for(const partial of [false,true]){
          const points=(s.points??[]).filter((p:Row)=>(p.isPartial===true)===partial);
          if(!points.length)continue;
          add({xaxis:'x'+suffix,yaxis:'y'+suffix,name:s.wavelengthLabel,fieldIndex:f.index,
            mode:'lines',type:'scatter',branch:column?'S':'M',
            x:points.map((p:Row)=>p.pupilCoordinate??null),
            y:points.map((p:Row)=>(options.opd?p.opdWaves:p.transverseAberration)??null)
          },nm,partial?'dot':'solid');
        }
      }
    }
    return {...f,keys};
  });
  const limit=options.opd ? options.limit : limits(traces.slice(start),'y',options.limit);
  const heading=summary?(ja?'総合収差図':'Aberration summary'):options.opd?(ja?'光路差ファン':'OPD fan'):(ja?'横収差':'Transverse aberration');
  const layout={title:heading+(options.configName?'   ·   '+options.configName:''),optics:{
    panels,fields:rows,fieldTitle:rows[0]?.mode,unit:options.opd?'λ':'mm',limit,
    names:ja?['メリジオナル','サジタル']:['Meridional','Sagittal']
  }};
  return {traces,layout};
}
