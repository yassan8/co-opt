import {useLabel,type Data} from '../../ui/components/SurfaceControls';
import {Choice} from './Controls';
import {setups,switchSetup,type Device} from './setups';
import type {PanelProps} from './model';

export function SetupPicker({side,source,change}:Pick<PanelProps,'source'|'change'>&{side:Device}){
  const t=useLabel();
  const name=side==='emitter'?t('光源','Source'):t('センサー','Sensor');
  const {entries,active}=setups(source.config.physicalOptics,side);
  const select=(i:number,items=entries)=>change(d=>switchSetup(d.settings,side,i,items));
  const add=()=>{
    const copy=structuredClone(entries[active]);
    copy.name=name+' '+(entries.length+1);
    select(entries.length,[...entries,copy]);
  };
  return <div className="po-tools po-presets">
    <Choice label={t('使用中の','Active ')+name} items={entries.map((x,i)=>[String(i),x.name||name+' '+(i+1)])}
      value={active} set={i=>select(Number(i))}/>
    <label>{t('名前','Name')} <input type="text" maxLength={80} value={entries[active].name} placeholder={name+' '+(active+1)}
      onChange={e=>select(active,entries.map((v,i)=>i===active?{...v,name:e.target.value}:v))}/></label>
    <div className="po-tools">
      <button onClick={add}>{t('複製して追加','Duplicate')}</button>
      <button disabled={entries.length===1} onClick={()=>select(Math.max(active-1,0),entries.filter((_,i)=>i!==active))}>{t('削除','Delete')}</button>
    </div>
  </div>;
}

export function deviceLabel(settings:Data,side:Device,fallback:string) {
  const {entries,active}=setups(settings,side);
  return entries[active].name||fallback+' '+(active+1);
}
