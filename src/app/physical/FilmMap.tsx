import {useEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react';
import {type Data,useLabel} from '../../ui/components/SurfaceControls';
import {mapRamp,mapPixel,mapGradient,onMapChange,readMapPalette} from '../../shared/map-palette';
import {Block,Choice,Metrics,Tick} from './Controls';
import {fmt,percent,run,saveCsv,validFilmGrid,type SurfaceData} from './model';
import {ExecutionDetails} from '../ExecutionPanel';
import {executionReport} from '../../shared/execution';

const axes=[['r','R'],['rs','Rₛ'],['rp','Rₚ'],['t','T'],['ts','Tₛ'],['tp','Tₚ'],['abs','A']];
function valuesAt(map:Data,k:number){
  const rs=map.rs[k],rp=map.rp[k],ts=map.ts[k],tp=map.tp[k];
  const r=(rs+rp)/2,t=(ts+tp)/2;
  return {r,rs,rp,t,ts,tp,abs:Math.max(0,1-r-t)};
}
const axis=(a:number,b:number,n:number)=>Array.from({length:n},(_,i)=>i===0?a:i===n-1?b:a+(b-a)*i/(n-1));
type Props={source:SurfaceData;index:number;film:Data;band:Data;edit:(p:Data)=>void};

// Changing the cursor never resamples the map. The marker is read separately
// in FP64 even on an accelerated map or between two grid samples.
export function FilmMap({source,index,film,band:b,edit}:Props){
  const t=useLabel();
  const [metric,choose]=useState('r');
  const [fixed,setFixed]=useState(false);
  const [matrix,setMatrix]=useState<Data>();
  const [reading,setReading]=useState<Data>();
  const [hover,setHover]=useState<number>();
  const palette=useSyncExternalStore(onMapChange,readMapPalette);
  const ramp=mapRamp(palette,'intensity');
  const canvas=useRef<HTMLCanvasElement>(null);
  const nx=b.count,ny=b.angleCount;
  const media=JSON.stringify([source.config.id,index,film,source.rows.map(r=>[r.surfaceId,r.material,r.rindex,r.abbe,r.interaction,r['object type']])]);
  const key=JSON.stringify([media,b.start,b.end,nx,b.minAngle,b.maxAngle,ny,b.mapEngine]);
  const cursor=JSON.stringify([media,b.readNm,b.angle]);
  useEffect(()=>{
    const controller=new AbortController();
    const id=setTimeout(async()=>{
      try{
        if(!validFilmGrid(b))
          throw Error(t('波長と角度を昇順で指定し、各軸2点以上、全体で65,536点以内にしてください。','Use increasing wavelengths and angles with at least 2 points per axis, up to 65,536 total.'));
        const request={op:'filmSpectrum',surfaceIndex:index,film,
          samples:axis(b.start,b.end,nx).map(wavelengthNm=>({wavelengthNm})),
          angleMap:{anglesDeg:axis(b.minAngle,b.maxAngle,ny),engine:b.mapEngine}};
        const reply=await run(source,request,controller.signal);
        if(!reply.result.angleMap)throw Error(t('計算モジュールを再読み込みしてください。','Reload the calculation module.'));
        if(!controller.signal.aborted)setMatrix({key,...reply});
      }catch(e){if(!controller.signal.aborted)setMatrix({key,error:(e as Error).message});}
    },200);
    return ()=>{clearTimeout(id);controller.abort();};
  },[key]);
  useEffect(()=>{
    const controller=new AbortController();
    const id=setTimeout(async()=>{
      try{
        const reply=await run(source,{op:'filmSpectrum',surfaceIndex:index,film,
          samples:[{wavelengthNm:b.readNm,angleDeg:b.angle}]},controller.signal);
        if(!controller.signal.aborted)setReading({cursor,row:reply.result.samples[0]});
      }catch(e){if(!controller.signal.aborted)setReading({cursor,error:(e as Error).message});}
    },100);
    return ()=>{clearTimeout(id);controller.abort();};
  },[cursor]);
  const answer=matrix?.key===key?matrix:undefined;
  const grid=answer?.result?.angleMap;
  const v=reading?.cursor===cursor?reading:undefined;
  const point=v?.row;
  const frame=useMemo(()=>{
    if(!grid)return;
    const cells=grid.rs.map((_:number,k:number)=>valuesAt(grid,k)[metric as keyof ReturnType<typeof valuesAt>]);
    const lo=fixed?0:cells.reduce((a:number,x:number)=>Math.min(a,x),1);
    const hi=fixed?1:cells.reduce((a:number,x:number)=>Math.max(a,x),0);
    return {cells,lo,hi};
  },[grid,metric,fixed]);
  useEffect(()=>{
    if(!frame)return;
    const ctx=canvas.current?.getContext('2d');
    if(!ctx)return;
    const image=ctx.createImageData(nx,ny);
    frame.cells.forEach((val:number,k:number)=>{
      const col=k%nx,row=ny-1-Math.floor(k/nx);
      const u=frame.hi-frame.lo<=1e-12?0.5:(val-frame.lo)/(frame.hi-frame.lo);
      mapPixel(ramp.bytes,image.data,4*(col+nx*row),u);
    });
    ctx.putImageData(image,0,0);
  },[frame,nx,ny,ramp]);
  const hit=(x:number,y:number)=>{
    const r=canvas.current!.getBoundingClientRect();
    const i=Math.min(nx-1,Math.max(0,Math.floor((x-r.left)*nx/r.width)));
    const j=ny-1-Math.min(ny-1,Math.max(0,Math.floor((y-r.top)*ny/r.height)));
    return j*nx+i;
  };
  const picked=hover!=null&&hover<nx*ny?hover:undefined;
  const u=(b.readNm-b.start)/(b.end-b.start),vpos=(b.maxAngle-b.angle)/(b.maxAngle-b.minAngle);
  const label=axes.find(a=>a[0]===metric)![1];
  function save(){
    saveCsv('film-map-S'+index,[['nm','angle_deg','R','Rs','Rp','T','Ts','Tp','A'],
      ...grid.rs.map((_:number,k:number)=>{const y=valuesAt(grid,k);
        return [grid.wavelengthsNm[k%nx],grid.anglesDeg[Math.floor(k/nx)],y.r,y.rs,y.rp,y.t,y.ts,y.tp,y.abs];
      })]);
  }
  return <Block title={t('分光マップ','Spectral map')} tools={<div className="po-tools">
    <Choice label={t('表示量','Plot')} value={metric} set={choose} items={axes}/>
    <Tick label="0–100%" on={fixed} set={setFixed}/>
    <button disabled={!grid} onClick={save}>CSV</button>
  </div>}>
    {answer?.error?<p role="alert">{answer.error}</p>:!frame?<p>{t('計算中…','Calculating…')}</p>:
      <figure className="po-band">
        <div className="po-map-y"><span>{fmt(b.maxAngle)}°</span><span>θ</span><span>{fmt(b.minAngle)}°</span></div>
        <div className="po-band-chart">
          <canvas ref={canvas} role="img" aria-label={t('波長・入射角マップ','Wavelength / angle map')+' · '+label}
            width={nx} height={ny} onPointerMove={e=>setHover(hit(e.clientX,e.clientY))}
            onPointerLeave={()=>setHover(undefined)} onClick={e=>{
              setHover(undefined);
              const k=hit(e.clientX,e.clientY);
              edit({readNm:grid.wavelengthsNm[k%nx],angle:grid.anglesDeg[Math.floor(k/nx)]});
            }}/>
          {u>=0&&u<=1&&vpos>=0&&vpos<=1&&<i style={{left:(((nx-1)*u+.5)/nx*100)+'%',top:(((ny-1)*vpos+.5)/ny*100)+'%'}}/>}
        </div>
        <div className="po-map-x"><span>{fmt(b.start)}</span><span>λ (nm)</span><span>{fmt(b.end)}</span></div>
        <div className="po-ramp"><span>{percent(frame.lo)}</span><b style={{background:mapGradient(ramp)}}/><span>{percent(frame.hi)}</span></div>
        <figcaption>{picked!=null?fmt(grid.wavelengthsNm[picked%nx])+' nm · '+fmt(grid.anglesDeg[Math.floor(picked/nx)])+'° · '+label+' '+percent(frame.cells[picked]):
          t('クリックして読取位置を移動','Click to move the reading')}</figcaption>
      </figure>}
    {v?.error&&<p role="alert">{v.error}</p>}
    {point&&<><div className="po-tools"><span data-film-probe>{fmt(point.wavelengthNm,9)} nm · {fmt(point.angleDeg,8)}° · FP64</span>
      </div>
      <Metrics rows={[[ 'R',percent(point.r)],['T',percent(point.t)],['A',percent((point.absorptionS+point.absorptionP)/2)],
        ['Rₛ',percent(point.rs)],['Rₚ',percent(point.rp)],['Δr (°)',fmt(point.deltaRDeg)],
        ['Tₛ',percent(point.ts)],['Tₚ',percent(point.tp)],['Δt (°)',fmt(point.deltaTDeg)]]}/></>}
    {grid&&<>
      <p data-film-backend={grid.engine.backend}>{nx} × {ny} · {grid.engine.backend}
        {grid.engine.maxAuditError!=null?' · Δ FP64 '+fmt(grid.engine.maxAuditError,3):''}
        {grid.engine.fallback?' · '+grid.engine.fallback:''}</p>
      <ExecutionDetails report={executionReport('filmSpectrum','completed',[answer!.step])}/>
    </>}
  </Block>;
}
