import {useId,useState} from 'react';
import {useLabel,type Data} from '../../ui/components/SurfaceControls';
import {fmt} from '../physical/model';
import {wall,type Housing} from './model';

type Point=[number,number,number];
function path(points:Point[],radial:boolean,X:(v:number)=>number,Y:(v:number)=>number){
  // In r-Z even a straight skew ray can curve. Interpolate in xyz first.
  const xy:string[]=[];
  for(let i=0;i<points.length;i++){
    const b=points[i],a=i?points[i-1]:b;
    const n=radial&&i>0?32:1;
    for(let j=1;j<=n;j++){
      const t=j/n,coord=(k:number)=>a[k]+(b[k]-a[k])*t;
      const v=radial?Math.hypot(coord(0),coord(1)):coord(1);
      xy.push(X(coord(2)).toFixed(3)+','+Y(v).toFixed(3));
    }
  }
  return xy.join(' ');
}
const categories=['direct','stray','blocked','other'];
const group=(kind:string)=>kind==='direct'?0:kind==='stray'?1:['absorbed','masked'].includes(kind)?2:3;
export function RayDiagram({report,selected}:{report:Data;selected:Data}){
  const t=useLabel(),clip=useId().replace(/:/g,'');
  const [view,mode]=useState('yz');
  const [shown,toggle]=useState([true,true,true,true]);
  const [focus,hover]=useState<Data>();
  const h:Housing=report.coLight,b=h.barrel,paths:Data[]=selected.paths;
  const active=paths.includes(focus)?focus:null;
  const sensor=selected.sensor,center=report.sensorCenterMm;
  const z=report.sensorZMm;
  const radial=view!=='yz';
  const plate=selected.id==='baffled'?h.baffles[Number(view)]:undefined;
  const limit=Math.max(b.entranceRadiusMm,b.exitRadiusMm,sensor.heightMm/2+Math.abs(center[1]),
      ...paths.map(p=>Math.hypot(...p.pointsMm[0].slice(0,2))));
  const left=Math.min(0,...paths.map(p=>p.pointsMm[0][2]));
  const span=(b.endMm-b.startMm)*.08;
  const zmin=plate?Math.max(0,plate.zMm-span):left;
  const zmax=plate?Math.min(z,plate.zMm+span):z;
  const margin=plate?Math.max(wall(b,plate.zMm)*.035,wall(b,plate.zMm)-plate.radiusMm):0;
  const ymin=plate?Math.max(0,plate.radiusMm-margin):radial?0:-limit;
  const ymax=plate?Math.max(wall(b,zmin),wall(b,zmax))+margin*.35:limit;
  const X=(v:number)=>41+669*(v-zmin)/(zmax-zmin);
  const Y=(v:number)=>198-171*(v-ymin)/(ymax-ymin);
  const labels=[t('直達','Direct'),t('迷光','Stray'),t('遮光','Blocked'),t('その他','Other')];
  const present=categories.map((_,i)=>paths.some(p=>group(p.kind)===i));
  const diagram=t('レンズ出口から受光面までの代表光線','Sampled rays from the last surface to the sensor');
  const line=(x:number,y:number,v:number,w:number)=><line x1={X(x)} x2={X(v)} y1={Y(y)} y2={Y(w)}/>;
  const options=selected.id==='baffled'?h.baffles:[];
  const zoom=t('遮光板を拡大','Baffle detail');
  const x0=plate?zmin:0;
  return <section className="cl-rays">
    <div className="cl-tools">
      <strong>{t('代表光線','Sample paths')}</strong>
      {categories.map((k,i)=>present[i]&&<button key={k} className={'cl-key cl-'+k} aria-pressed={shown[i]}
        onClick={()=>{hover(undefined);toggle(shown.map((s,j)=>j===i?!s:s));}}><i/>{labels[i]}</button>)}
      <div className="cl-tools cl-end"><button onClick={()=>mode('yz')} aria-pressed={!radial}>Y–Z</button>
        <button onClick={()=>mode('rz')} aria-pressed={radial&&!plate}>r–Z</button>
        {options.length===1&&<button onClick={()=>mode('0')} aria-pressed={!!plate}>{zoom}</button>}
        {options.length>1&&<select aria-label={zoom} value={plate?view:''} onChange={e=>mode(e.target.value||'rz')}>
          <option value="">{zoom}</option>{options.map((p,i)=><option key={i} value={i}>{i+1} · Z {p.zMm}</option>)}
        </select>}
      </div>
    </div>
    <svg viewBox="0 0 746 236" role="img" aria-label={diagram} onPointerLeave={()=>hover(undefined)}>
      <defs><clipPath id={clip}><rect x="40" width="672" y="23" height="178"/></clipPath></defs>
      <g className="cl-grid">
        {Array.from({length:6},(_,i)=>x0+(zmax-x0)*i/5).map(v=><g key={v}>
          {line(v,ymax,v,ymin)}
          <text x={X(v)} y="216" textAnchor="middle">{fmt(v,5)}</text></g>)}
        {Array.from({length:5},(_,i)=>ymin+(ymax-ymin)*i/4).map(r=><g key={r}>
          {line(zmin,r,zmax,r)}
          <text x="34" y={Y(r)+4} textAnchor="end">{fmt(r,plate?4:3)}</text>
          </g>)}
        <text x="6" y="14">{radial?'r':'Y'} (mm)</text>
        <text x="380" y="232" textAnchor="middle">Z (mm)</text>
        {!plate&&<text x={X(z)} y="14" textAnchor="end">{t('受光面','Sensor')}</text>}
        {options.map((r,i)=>r.zMm>=zmin&&r.zMm<=zmax&&<text key={i} x={X(r.zMm)} y={Math.max(14,Y(wall(b,r.zMm))-6)} textAnchor="middle">{i+1}</text>)}
      </g>
      <g clipPath={'url(#'+clip+')'}>
        <g className="cl-edges">
          {selected.id!=='open'&&(radial?[1]:[1,-1]).map(side=><g key={side}>
            {line(b.startMm,side*b.entranceRadiusMm,b.endMm,side*b.exitRadiusMm)}
            {options.map((r,i)=><g key={i} className="cl-ring">{line(r.zMm,side*r.radiusMm,r.zMm,side*wall(b,r.zMm))}</g>)}
          </g>)}
          <g className="cl-screen">{line(z,radial?0:center[1]-sensor.heightMm/2,z,radial?limit:center[1]+sensor.heightMm/2)}</g>
        </g>
        {[3,0,2,1].flatMap(i=>shown[i]?paths.filter(p=>group(p.kind)===i).map((p,j)=>
          <polyline key={i+'-'+j} points={path(p.pointsMm,radial,X,Y)}
            className={'cl-ray cl-'+categories[i]+(active===p?' is-active':active?' is-muted':'')}
            onPointerEnter={()=>hover(p)} onPointerLeave={()=>hover(undefined)}/>):[])}
      </g>
    </svg>
    <p>{active?<>{active.wavelengthNm} nm · #{active.index+1} · {t('内壁','Wall')} {active.wallHits} · {t('遮光板','Baffle')} {active.baffleHits} · {t('散乱','Scatter')} {active.scatters} · {fmt(active.residualPowerMw*1e6,5)} nW</>:
      plate?<>{t('開口半径','Clear radius')} {fmt(plate.radiusMm)} mm · {t('内壁からの張り出し','Lip depth')} {fmt((wall(b,plate.zMm)-plate.radiusMm)*1000,5)} µm</>:
      radial?t('r は光軸からの距離。緑線は受光面の位置です。','r is distance to the axis. Green line marks the sensor plane.'):
      t('Y–Z 投影。周方向の反射点も含みます。壁までの距離は r–Z で確認できます。','Y–Z projection includes skew rays. Switch to r–Z to check wall intersections.')}</p>
  </section>;
}
