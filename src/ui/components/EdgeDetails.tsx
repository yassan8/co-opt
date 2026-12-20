import { useAcceptedLensConfiguration } from '../../app/optimizer-lens-preview';
import { uiText as t } from '../../shared/ui-language';
import { primaryTraceRows } from '../../../data/optical-subsystems';
import { requirementConstraintResiduals } from '../../../optimization/sqp-feasibility';

type Edge = {from:number; to:number; height:number; material:string; current:number};
const pair=(e:Edge)=>'S'+e.from+'–S'+e.to;
const mm=(n:number)=>!Number.isFinite(n)?'—':Number(n.toFixed(6))===0 && n!==0?n.toExponential(3):n.toFixed(6);

// The individual values explain one aggregate. They are never inserted into
// the merit table, which would double count the weight of this requirement.
export function EdgeDetails({row,full=false}:{row:Record<string,any>;full?:boolean}) {
  const system=(window as any).__cooptSystemConfig;
  const key=String(row.configId??'').trim() || String(system?.activeConfigId??'');
  const config=system?.configurations?.find(c=>String(c.id)===key || c.name===key);
  const preview=useAcceptedLensConfiguration(config?.id ?? key);
  const editor=(window as any).meritFunctionEditor;
  const data:Edge[]=editor?.elementEdges?.(row,preview?primaryTraceRows(preview):undefined) ?? [];
  const maximum=String(row.param1).toUpperCase()==='MAX';
  const mode=maximum?'MAX':'MIN';
  const complete=data.every(e=>Number.isFinite(e.current));
  const peak=complete ? data.slice().sort((a,b)=>maximum?b.current-a.current:a.current-b.current)[0] : undefined;
  const target=Number(row.target??0), tolerance=Math.max(0,Number(row.tol??0));
  const all=maximum?row.op==='<=':row.op==='>=';
  const test=Number.isFinite(target) && Number.isFinite(tolerance) && ['<=','>=','='].includes(row.op);
  const operator=row.op==='<='?'≤':row.op==='>='?'≥':row.op;
  return <div className="requirement-matrix edge-details">
    <div className="requirement-matrix-summary">
      {full && <strong>{t('All lens edges')}</strong>}
      <strong>{mode} {peak ? pair(peak)+' '+mm(peak.current)+' mm' : complete ? '—' : 'FAIL'}</strong>
      {test && <span>{operator} {target} mm{tolerance>0?' ± '+tolerance:''}</span>}
    </div>
    <div className="requirement-matrix-scroll">
      <table aria-label={t('All lens edges')}>
        <thead><tr><th scope="col">{t('Surface')}</th>
          {full && <th scope="col">{t('Material')}</th>}
          <th scope="col">{t('Evaluation radius')} (mm)</th>
          <th scope="col">{t('Edge thickness')} (mm)</th>
          <th scope="col">{t('Status')}</th>
        </tr></thead>
        <tbody>{data.map(e=>{
          const selected=peak && e.current===peak.current;
          const valid=Number.isFinite(e.current);
          const compare=test && (all || selected);
          const failed=!valid || (compare && requirementConstraintResiduals(row.op,e.current,target,tolerance).some(v=>v>0));
          return <tr key={e.from} data-edge={e.from} data-extreme={selected?mode:undefined}>
            <th scope="row" title={e.material}>{pair(e)}</th>
            {full && <td>{e.material}</td>}
            <td title={String(e.height)}>{Number(e.height.toFixed(6))}</td>
            <td title={String(e.current)} className={failed?'is-failed':selected?'is-peak':''}>{mm(e.current)}</td>
            <td className={failed?'is-failed':''}>{!valid?'FAIL':!compare?'—':failed?t('Not met'):t('Met')}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>
  </div>;
}
