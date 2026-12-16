import {useState} from 'react';
import {mdiMessage} from '../../app/EditorDialog';
import {meshVariables,selectPatchXY,setMeshAxes} from '../../analysis/surface-net.mjs';
import {controlNet} from '../../analysis/surface-edit.mjs';
import {NumberBox,Variable,VariableHead,display,useLabel,type Controls,type Data} from './SurfaceControls';

function KnotInput({name,knots,write}:{name:string;knots:number[];write:(v:number[])=>void}) {
  const [text,setText]=useState(knots.join(' '));
  return <label className="sv-knots">{name} <input aria-label={name} value={text} spellCheck={false}
    aria-invalid={!knots.every(Number.isFinite)} onChange={e=>{
      const value=e.target.value;
      setText(value);
      write(value.trim().split(/[,\s]+/).map(Number));
    }}/></label>;
}
export function SurfaceNet({ctx,component=-1}:{ctx:Controls;component?:number}) {
  const t=useLabel(),xyz=component===-1;
  const get=(s:Data)=>xyz?s:s.deformations[component];
  const net=get(ctx.shape),data=net.points as number[][][];
  const prefix=ctx.id+(xyz?'.patch':'.'+net.id+'.nurbsHeight');
  const change=(fn:(n:Data)=>void)=>ctx.edit(s=>fn(get(s)));
  const [selection,select]=useState([0,0]);
  const [i,j]=selection;
  const [dimensions,resize]=useState([data[0].length,data.length,net.degreeU,net.degreeV]);
  const [generation,reset]=useState(0);
  const [n,m,p,q]=dimensions;
  const z=xyz?2:0;
  let amplitude=0;
  for(const row of data)for(const point of row) if(Number.isFinite(point[z]))amplitude=Math.max(amplitude,Math.abs(point[z]));
  const keys=xyz?['x','y','z','logW']:['h','logW'];
  const selected=new Set<string>(ctx.settings.optimization.variables.map((v:Data)=>v.id));
  const axisName=(key:string)=>key==='logW'?'w':key.toUpperCase();
  return <section className="sv-net">
    <div className="sv-line">
      <strong>{t('制御メッシュ','Control mesh')}　{data[0].length} × {data.length}</strong>
      <span>{t('次数','Degree')} U {net.degreeU} · V {net.degreeV}</span>
      {xyz?<label>{t('法線の向き','Orientation')} <select value={net.orientation}
        onChange={e=>change(a=>{a.orientation=Number(e.target.value);})}><option value={1}>+1</option><option value={-1}>−1</option></select></label>
        :['xmin','xmax','ymin','ymax'].map(k=><label key={k}>{k} <NumberBox value={net[k]} label={k} set={v=>change(a=>{a[k]=v;})}/></label>)}
    </div>
    <div className="sv-line sv-net-axes" role="group" aria-label={t('全制御点の変数','Variables across control points')}>
      <strong>{t('全点の V','V for all points')}</strong>
      {keys.map(key=>{
        const ids=meshVariables(net,prefix,[key]);
        const count=ids.filter(id=>selected.has(id)).length;
        return <label key={key}><input type="checkbox" checked={count===ids.length}
          ref={el=>{if(el)el.indeterminate=count>0&&count<ids.length;}}
          aria-label={t('全点の V ','V for all points ')+axisName(key)}
          onChange={e=>ctx.update(d=>setMeshAxes(d.settings,net,prefix,[key],e.target.checked))}/>
          {axisName(key)} <small>{count}/{ids.length}</small></label>;
      })}
    </div>
    {xyz&&amplitude===0&&!meshVariables(net,prefix,['z']).some(id=>selected.has(id))&&
      <small>{t('全点の Z が 0 で固定されています。面に高さをつけるには Z を編集するか、Z にも V を付けます。',
        'All Z values are fixed at zero. Edit Z or enable V for Z to vary the surface height.')}</small>}
    <div className="sv-net-body">
      <div>
        <div className="sv-grid" role="group" aria-label={t('制御メッシュ','Control mesh')} style={{gridTemplateColumns:'repeat('+data[0].length+', minmax(48px, 1fr))'}}>
          {data.map((row,b)=>row.map((pt,a)=>{
            const intensity=amplitude?Math.abs(pt[z])/amplitude:0;
            const axes=keys.filter(key=>selected.has(prefix+'.'+a+'.'+b+'.'+key)).map(axisName).join('');
            const status=axes?'V '+axes:t('固定','Fixed');
            return <button type="button" key={a+'-'+b} aria-label={'P '+a+' '+b} aria-description={status} title={'P '+a+', '+b+'  '+pt.join(', ')+'  '+status}
              aria-pressed={a===i&&b===j} onClick={()=>select([a,b])}
              style={{backgroundColor:pt[z]<0?'rgba(217,119,6,'+intensity*.38+')':'rgba(29,108,185,'+intensity*.35+')'}}>
              <span>{display(pt[z])}</span><span className={axes?'sv-net-v':''}>{status}</span></button>;
          }))}
        </div>
        <small>i → · j ↓　{xyz?'Z':'H'} (mm)　±{display(amplitude)}</small>
      </div>
      <div className="sv-scroll">
        <table><thead><tr><th>P {i},{j}</th><th>{t('値','Value')}</th><th>{t('単位','Unit')}</th><VariableHead/></tr></thead>
          <tbody>{keys.map((key,k)=>{
            const id=prefix+'.'+i+'.'+j+'.'+key;
            return <tr key={id}><th>{axisName(key)}</th>
              <td><NumberBox value={data[j][i][k]} label={id} set={v=>change(a=>{a.points[j][i][k]=v;})}/></td>
              <td>{key==='logW'?'1':'mm'}</td>
              <Variable ctx={ctx} id={id} disabled={key==='logW'&&i===0&&j===0}/>
            </tr>;
          })}</tbody>
        </table>
        <small>{t('w > 0。可変時は log(w) に上下限を適用。P 0,0 の重みは固定。','w > 0. Bounds apply to log(w). Weight P 0,0 stays fixed.')}</small>
      </div>
    </div>
    {['U','V'].map(k=><KnotInput key={k+generation} name={k+' '+t('ノット','knots')} knots={net[k]} write={v=>change(a=>{a[k]=v;})}/>)}
    <details><summary>{t('制御メッシュの再作成','Replace control mesh')}</summary>
      <div className="sv-line">
        {['nU','nV','p','q'].map((name,k)=><label key={name}>{name}
          <NumberBox label={name} value={dimensions[k]} set={v=>resize(dimensions.map((a,b)=>b===k?v:a))}/></label>)}
        <button type="button" disabled={![m,n,p,q].every(Number.isInteger)||m<=q||n<=p||Math.min(p,q)<1||Math.max(p,q)>5||Math.max(m,n)>128}
          onClick={async ()=>{
            if(!await mdiMessage({title:'Change surface type',message:t('制御点と変数設定を初期化しますか？','Reset the control points and variable selections?'),accept:'Replace'}))return;
            const replacement=controlNet(net.kind,ctx.radius,n,m,p,q);
            ctx.update(d=>{
              setMeshAxes(d.settings,net,prefix,keys,false);
              if(xyz)selectPatchXY(d.settings,replacement,ctx.id);
              const surface=d.group.rows[ctx.index].shape;
              Object.assign(get(surface),replacement);
            });
            select([0,0]);reset(generation+1);
          }}>{t('平面のメッシュに置換','Replace with a flat mesh')}</button>
      </div>
    </details>
  </section>;
}
