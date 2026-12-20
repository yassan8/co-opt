import {useState} from 'react';
import {NumberBox,Variable,VariableHead,display,useLabel,type Controls,type Data} from './SurfaceControls';
import {zoneParameterKeys} from '../../analysis/surface-variables.mjs';
import './surface-zones.css';

const unit=(key:string)=>key==='c'?'mm⁻¹':key==='k'?'1':'mm^'+(1-Number(key.slice(1)));

export function SurfaceZones({ctx}:{ctx:Controls}) {
  const t=useLabel();
  const [selection,select]=useState('');
  const [mode,setMode]=useState('surface');
  const [reference,setReference]=useState('absolute');
  const [target,setTarget]=useState('');
  const [wl,choose]=useState('');
  const choices=Array.from(new Set((ctx.sources??[]).filter(s=>s.enabled!==false).map(s=>Number(s.wavelength)*1000)
    .concat(Number(ctx.settings.wavelengthNm)).filter(w=>Number.isFinite(w)&&w>0)));
  const wavelengthNm=choices.includes(Number(wl))?Number(wl):
    choices.includes(ctx.settings.wavelengthNm)?Number(ctx.settings.wavelengthNm):choices[0];
  const {id,shape,radius,settings}=ctx;
  const zones:Data[]=shape.base.zones;
  const i=Math.max(0,zones.findIndex(z=>z.id===selection));
  const zone=zones[i];
  const preview=ctx.previewPower;
  const upper=(index:number)=>zones[index+1]?.innerMm??radius;
  const prefix=(z:Data)=>id+'.base.zone.'+z.id+'.';
  const vars=settings.optimization.variables as Data[];
  const boundaryVariable=(j:number)=>!!zones[j] && vars.some(v=>v.id===prefix(zones[j])+'innerMm');
  const active=(z:Data,j:number)=>{
    const keys=vars.filter(v=>v.id.startsWith(prefix(z))&&!v.id.endsWith('.innerMm')).map(v=>v.id.split('.').at(-1));
    if (boundaryVariable(j)) keys.push(t('内半径','Inner'));
    if (j+1<zones.length?boundaryVariable(j+1):ctx.apertureV?.active) keys.push(t('外半径','Outer'));
    return keys;
  };
  const linked=vars.some(v=>v.links?.some((link:Data)=>link.id.startsWith(prefix(zone))))||
    (settings.editor?.separateGradient && settings.gradient?.variables?.some((key:string)=>key.startsWith(prefix(zone))));
  const whyBlocked=!i?t('最初のゾーンには内側の領域がありません。','The first zone has no inner neighbour.'):
    linked?t('先に変数の連動または個別の微分対象を解除してください。','Release the linked or separate gradient variable first.'):
    vars.some(v=>v.id.startsWith(prefix(zone)))?t('このゾーンのVを外してから結合してください。','Clear V on this zone before merging.'):undefined;
  const valid=zones.every((z,j)=>Number.isFinite(z.innerMm)&&(j?z.innerMm>zones[j-1].innerMm:z.innerMm===0)&&z.innerMm<radius);
  const split=()=>{
    let j=1;
    while(zones.some(z=>z.id==='z'+j))j++;
    const next={...zone,id:'z'+j,innerMm:(zone.innerMm+upper(i))/2};
    ctx.edit(s=>s.base.zones.splice(i+1,0,next));
    select(next.id);
  };
  const remove=()=>{
    ctx.edit(s=>s.base.zones.splice(i,1));
    select(zones[i-1].id);
  };
  const edgeRow=(j:number)=>{
    const outer=j>i;
    const title=outer?t('外半径','Outer radius'):t('内半径','Inner radius');
    // The adjacent cells always edit the same next-zone inner radius.
    if (j===0) return <tr><th>{title}</th><td>0</td><td>mm</td><td colSpan={4}>{t('光軸で固定','Fixed at axis')}</td></tr>;
    if (j===zones.length) return <tr>
      <th>{title}</th><td>{display(radius)}</td><td>mm</td>
      <td><input type="checkbox" aria-label={t('可変 外半径（LDE開口半径）','Variable outer radius (LDE clear radius)')}
        checked={!!ctx.apertureV?.active} disabled={!ctx.apertureV||ctx.apertureV.locked}
        onChange={event=>ctx.apertureV?.toggle(event.target.checked)}/></td>
      <td colSpan={3}>{t('LDEの開口半径と共通','LDE clear radius')}</td>
    </tr>;
    const name=prefix(zones[j])+'innerMm';
    return <tr key={name}>
      <th title={outer?t('次のゾーンの内半径','Next inner radius'):t('前のゾーンの外半径','Previous outer radius')}>{title}</th>
      <td><NumberBox label={name} value={zones[j].innerMm} set={n=>ctx.edit(s=>{s.base.zones[j].innerMm=n;})}/></td>
      <td>mm</td><Variable ctx={ctx} id={name}/>
    </tr>;
  };
  return <section className="sv-zones">
    <div className="sv-line">
      <strong>{t('輪帯','Zones')} {zones.length}/20</strong>
      <button type="button" disabled={zones.length>=20||!valid} onClick={split}>{t('選択ゾーンを分割','Split selected zone')}</button>
      <button type="button" disabled={!!whyBlocked} title={whyBlocked} onClick={remove}>{t('内側と結合','Merge into previous')}</button>
    </div>
    <div className="sv-zone-edit">
      <div className="sv-scroll"><table aria-label={t('ゾーンの半径','Zone radii')}>
        <thead><tr><th>{t('選択','Edit')}</th><th>{t('内半径','Inner')} (mm)</th><th>{t('外半径','Outer')} (mm)</th><th>c (mm⁻¹)</th><th>V</th></tr></thead>
        <tbody>{zones.map((z,j)=><tr key={z.id} aria-selected={i===j} onClick={()=>select(z.id)}>
          <th><button type="button" aria-label={t('ゾーン ','Zone ')+(j+1)} aria-pressed={i===j}>{j+1}</button></th>
          <td>{j?<NumberBox label={t('ゾーン ','Zone ')+(j+1)+t(' 内半径 (mm)',' inner radius (mm)')} value={z.innerMm}
            set={n=>ctx.edit(s=>{s.base.zones[j].innerMm=n;})}/>:0}</td>
          <td>{display(upper(j))}</td><td>{display(z.c)}</td><td>{active(z,j).join(', ')}</td>
        </tr>)}</tbody>
      </table></div>
      <div className="sv-scroll"><table key={zone.id} aria-label={t('ゾーン係数','Zone coefficients')}>
        <thead><tr><th>{t('ゾーン ','Zone ')}{i+1}</th><th>{t('値','Value')}</th><th>{t('単位','Unit')}</th><VariableHead/></tr></thead>
        <tbody>{edgeRow(i)}{edgeRow(i+1)}{zoneParameterKeys.map(key=>{
          const name=prefix(zone)+key;
          return <tr key={key}><th>{key.toUpperCase().startsWith('A')?'A'+key.slice(1):key}</th>
            <td><NumberBox label={name} value={zone[key]} set={n=>ctx.edit(s=>{s.base.zones[i][key]=n;})}/></td>
            <td>{unit(key)}</td><Variable ctx={ctx} id={name}/>
          </tr>;
        })}</tbody>
      </table></div>
    </div>
    <div className="sv-line sv-power">
      <strong>{t('ゾーン ','Zone ')}{i+1} · {t('面積平均','Area mean')}</strong>
      <label>{t('対象','Power')}<select value={mode} onChange={e=>setMode(e.target.value)}>
        <option value="surface">{t('面単体','Surface only')}</option><option value="lens">{t('レンズ単体','Single lens')}</option><option value="system">{t('光学系全体','Entire system')}</option>
      </select></label>
      <label>{t('基準','Reference')}<select value={reference} onChange={e=>setReference(e.target.value)}>
        <option value="absolute">{t('絶対値','Absolute')}</option>
        <option value="paraxial">{t('近軸差','Relative to axis')}</option>
      </select></label>
      <label>{t('波長 (nm)','Wavelength (nm)')}<select value={wavelengthNm??''} onChange={e=>choose(e.target.value)}>
        {choices.map(n=><option key={n} value={String(n)}>{+n.toFixed(5)}</option>)}
      </select></label>
      <label>{t('平均の目標 (Dptr)','Mean target (Dptr)')}<input type="number" step="any" value={target} onChange={e=>setTarget(e.target.value)}/></label>
      <button type="button" disabled={!valid||!target.trim()||!Number.isFinite(Number(target))||!wavelengthNm}
        onClick={()=>ctx.setPower?.({powerMode:mode,powerReference:reference,wavelengthNm,innerMm:zone.innerMm,outerMm:upper(i),fit:{targetDptr:Number(target)}})}>
        {t('曲率 c を求める','Solve for c')}</button>
    </div>
    <div className="sv-eq-note">
      {mode==='surface'?t('面単体は屈折率差 × 周方向の曲率。','Interface power uses the index step and circumferential curvature.'):
        mode==='lens'?t('選択面を前面、次の面を後面とする単レンズの後頂点屈折力です。','Back vertex power of the selected surface paired with the next surface.'):
        t('光学系全体は軸上平行光を追跡し、最終屈折面の後頂点を基準にします。全区間の透過が必要です。',
          'Axial parallel rays, referred to the final refracting vertex. The zone must transmit.')}
      {' '}{t('ここでは平均に合わせて c だけを調整します。高さごとに合わせるには「評価・制約」の「ゾーン屈折力」を使います。','This adjusts c to match the mean. Use Zone power in Evaluation and constraints to match each height.')}
    </div>
    {preview?.variableId===prefix(zone)+'c' && preview.powerMode===mode && preview.powerReference===reference &&
      preview.wavelengthNm===wavelengthNm && target.trim()!=='' && preview.targetDptr===Number(target) && <output className="sv-power-result">
      {preview.powerMode==='surface'?t('面単体','Surface only'):mode==='lens'?t('レンズ単体','Single lens'):t('光学系全体','Entire system')}
      {' · '}{preview.powerReference==='absolute'?t('絶対値','Absolute'):t('近軸差','Relative to axis')}
      {' · '}{display(preview.wavelengthNm)} nm · {t('平均','Mean')} {display(preview.meanDptr)} D · σ {display(preview.spreadDptr)} D
      {' · '}{preview.backend==='native-rust'?'Native Rust':'Rust-WASM'}
    </output>}
    {!valid&&<p role="alert">{t('内半径は0から始め、開口半径より小さく、昇順に指定してください。','Enter increasing inner radii from zero to below the clear radius.')}</p>}
    <div className="sv-eq-note">{t('内半径が隣り合うゾーンの境界です。最外周はLDEの開口半径まで。サグを自動でつなぎ、境界の法線には外側の式を使います。',
      'Each inner radius defines a join. The last zone extends to the clear aperture. Sag is continuous. The outer formula supplies the normal on a join.')}</div>
  </section>;
}
