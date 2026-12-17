import {selectPatchXY} from '../../analysis/surface-net.mjs';
import {useState} from 'react';
import {mdiMessage} from '../../app/EditorDialog';
import {addComponent,appendTerm,baseKinds,componentKinds,setBase,setShape,restoreShape,termKeys} from '../../analysis/surface-edit.mjs';
import {NumberBox,Variable,VariableHead,useLabel,type Controls,type Data} from './SurfaceControls';
import {SurfaceZones} from './SurfaceZones';
import {SurfaceNet} from './SurfaceNet';
import {typeLabel} from './SurfaceTypes';

import {surfaceNames as names} from '../../analysis/surface-presets.mjs';
function Terms({ctx,index}:{ctx:Controls;index:number}) {
  const t=useLabel(),base=index===-1;
  const get=(s:Data)=>base?s.base:s.deformations[index];
  const d=get(ctx.shape);
  const prefix=ctx.id+(base?'.base.profile':'.'+d.id+'.'+d.kind);
  const keys=termKeys(d.kind);
  const change=(fn:(part:Data)=>void)=>ctx.edit(s=>fn(get(s)));
  return <>
    <div className="sv-line">
      {['L','Lx','Ly'].filter(k=>k in d).map(k=><label key={k}>{k} (mm)
        <NumberBox label={prefix+'.'+k} value={d[k]} set={v=>change(a=>{a[k]=v;})}/></label>)}
      {d.kind==='xy' && <label><input type="checkbox" checked={!!d.symmetricX}
        onChange={e=>change(a=>{a.symmetricX=e.target.checked;})}/>{t('X反転対称','Even in X')}</label>}
      <button type="button" onClick={()=>change(appendTerm)}>{t('項を追加','Add term')}</button>
    </div>
    <div className="sv-scroll">
      <table><thead><tr>{keys.map(k=><th key={k}>{k==='component'?t('角度','Angle'):
          d.kind==='xy'?(k==='i'?t('x 次数 i','x power i'):t('y 次数 j','y power j')):k}</th>)}
        <th>{d.kind==='xy'?t('係数 A','Coefficient A'):t('係数','Coefficient')}</th><th>{t('単位','Unit')}</th><VariableHead/><th/></tr></thead>
        <tbody>{d.terms.map((term:Data,i:number)=>{
          const id=prefix+'.'+keys.map(k=>term[k]).join('.');
          const unit=term.p==null?'mm':'mm^'+(1-term.p);
          const active=ctx.settings.optimization.variables.some(v=>v.id===id);
          return <tr key={i}>
            {keys.map(k=><td key={k} className="sv-order">{k==='component'?
              <select aria-label={k+' '+i} value={term[k]} disabled={active} onChange={e=>change(a=>{a.terms[i][k]=e.target.value;})}>
                <option>cos</option><option>sin</option></select>:
              <NumberBox label={prefix+' '+k+' '+i} value={term[k]} disabled={active} set={v=>change(a=>{
                a.terms[i][k]=v;
                if(k==='p') delete a.terms[i].unit;
              })}/>}</td>)}
            <td><NumberBox value={term.a} label={id} set={v=>change(a=>{a.terms[i].a=v;})}/></td>
            <td>{unit}</td><Variable ctx={ctx} id={id} disabled={d.symmetricX&&term.i%2===1}/>
            <td><button type="button" aria-label={t('削除 ','Delete ')+id} disabled={active}
              onClick={()=>change(a=>a.terms.splice(i,1))}>×</button></td>
          </tr>;
        })}</tbody>
      </table>
    </div>
  </>;
}
export function SurfaceShape({ctx,row}:{ctx:Controls;row:Data}) {
  const t=useLabel(),[add,setAdd]=useState('xy');
  const {shape,id,settings}=ctx;
  const xyz=shape.kind==='nurbsPatch';
  const base=shape.base,kind=xyz?shape.kind:base.kind;
  const old=kind==='legacyToric',params=base?Object.keys(base).filter(k=>!['kind','terms','zones'].includes(k)):[];
  const hasForbes=shape.deformations?.some(d=>d.kind.startsWith('q'));
  const active=(p:string)=>settings.optimization.variables.some(v=>v.id.startsWith(id+p));
  return <div className="sv-shape">
    <div className="sv-line">
      <label>{t('基底面','Base surface')} <select aria-label={t('基底面','Base surface')} value={kind}
        disabled={active('.base.')||active('.patch.')} onChange={async e=>{
          const type=e.target.value;
          if ((type==='nurbsPatch'||xyz) && !await mdiMessage({title:'Change surface type',message:t('現在の面を新しい平面で置き換えますか？','Replace this surface with a new flat surface?'),accept:'Replace'})) return;
          ctx.update(d=>{
            const next=setBase(shape,type,ctx.radius);
            setShape(d.group.rows[ctx.index],next);
            if(type==='nurbsPatch')selectPatchXY(d.settings,next,id);
          });
        }}>
        {(old?['legacyToric',...baseKinds]:baseKinds).map(k=><option key={k} value={k}
          disabled={hasForbes&&k!=='conic'||k==='nurbsPatch'&&active('.')}>{typeLabel(names[k])}</option>)}
      </select></label>
      <span className="sv-id" title={id}>{id}</span>
      {row.surfaceOriginal && <button type="button" disabled={active('.')}
        title={t('この面の V を解除して元の曲率・係数・変数を復元します。','Clear V on this face to restore the original curvature, coefficients and variables.')} onClick={()=>ctx.update(d=>restoreShape(d.group.rows[ctx.index]))}>
        {t('移行前の面に戻す','Restore original surface')}</button>}
    </div>
    {xyz?<SurfaceNet ctx={ctx}/>:<>
      {!!params.length && <div className="sv-scroll"><table><thead>
        <tr><th>{t('変数名','Parameter')}</th><th>{t('値','Value')}</th><th>{t('単位','Unit')}</th><VariableHead/></tr>
      </thead><tbody>{params.map(k=>{
        const name=id+'.base.'+k;
        const fixed=k==='axisDeg'||k==='k'&&shape.deformations?.some(d=>['qbfs','q2d'].includes(d.kind));
        const caption=k==='c'?t('曲率 c','Curvature c'):k==='k'?t('円錐定数 k','Conic k'):k;
        return <tr key={name}><th>{caption}</th>
          <td><NumberBox label={name} disabled={fixed&&k==='k'} value={base[k]} set={v=>ctx.edit(s=>{s.base[k]=v;})}/></td>
          <td>{k.startsWith('k')?'1':k==='axisDeg'?'°':'mm⁻¹'}</td>
          <Variable ctx={ctx} id={name} disabled={fixed}/></tr>;
      })}</tbody></table></div>}
      {kind==='conic' && base.c===0 && shape.deformations?.some(d=>d.kind==='xy') &&
        !settings.optimization.variables.some(v=>v.id===id+'.base.c') &&
        <div className="sv-eq-note">{t('基底面は平面で固定中です。曲率も最適化するには c の V をオンにします。',
          'The base is fixed at zero curvature. Check V for c to optimize curvature as well.')}</div>}
      {kind==='multiZone'&&<SurfaceZones ctx={ctx}/>}
      {kind==='toroidalY'&&<Terms ctx={ctx} index={-1}/>}
      {(shape.deformations??[]).map((d:Data,i:number)=><section key={d.id} className="sv-component">
        <div className="sv-line">
          <strong>{names[d.kind]} · {d.id}</strong>
          <button type="button" disabled={active('.'+d.id+'.')} onClick={()=>ctx.edit(s=>s.deformations.splice(i,1))}>{t('変形を削除','Remove deformation')}</button>
        </div>
        {d.kind==='nurbsHeight'?<SurfaceNet ctx={ctx} component={i}/>:<Terms ctx={ctx} index={i}/>}
      </section>)}
      <div className="sv-line sv-section">
        <strong>{t('追加変形','Deformations')}</strong>
        <select value={add} aria-label={t('追加変形','Deformation')} onChange={e=>setAdd(e.target.value)}>
          {componentKinds.map(k=><option key={k} value={k}>{typeLabel(names[k])}</option>)}
        </select>
        <button type="button" disabled={add.startsWith('q')&&(hasForbes||kind!=='conic'||add!=='qcon'&&(base.k!==0||active('.base.k')))}
          onClick={()=>ctx.edit(s=>addComponent(s,add,ctx.radius))}>{t('変形を追加','Add deformation')}</button>
        {add.startsWith('q')&&<small>{t('Qは円錐面に1種類。Qbfs・Q2Dは k = 0。','One Q basis per conic. Qbfs and Q2D require k = 0.')}</small>}
      </div>
    </>}
  </div>;
}
