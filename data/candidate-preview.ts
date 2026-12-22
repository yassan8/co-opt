import { parseCandidateRules, type CandidateRules } from './candidate-schema.ts';
import { checkTable, columnKey, plainDecimal, type DiscreteGroup } from './discrete-table.ts';
import { candidateCollector } from './discrete-generation.ts';

export type CandidateReport={
  engine:'native-rust'|'rust-wasm';
  rows:{row:string[];digits:string[];from:number;distance:number}[];
  stats:{nodes:number;evaluated:number;matches:number;pruned:number;distancePruned:number;duplicates:number;
    invalid:number;firstError?:string|null;workLimitReached:boolean;resultLimitReached:boolean};
  mode:'append'|'replace';
};

export function generationInput(table:DiscreteGroup,rules:CandidateRules) {
  checkTable(table);
  const plan=parseCandidateRules(rules);
  return {
    columns:table.columns.map(c=>({key:columnKey(c),kind:c.field==='material'?'material':c.field.startsWith('radius')?'radius':'number'})),
    rows:table.candidates.map(row=>row.values.map(String)),
    current:table.candidates.findIndex(c=>c.id===table.current),rules:plan,
  };
}

export async function previewCandidates(table:DiscreteGroup,rules:CandidateRules,signal?:AbortSignal) {
  const payload=JSON.stringify(generationInput(table,rules));
  if (signal?.aborted) throw new DOMException('Cancelled','AbortError');
  const worker=new Worker(new URL('./candidate-worker.ts',import.meta.url),{type:'module'});
  let abort:()=>void;
  try {
    return await new Promise<CandidateReport>((resolve,reject)=>{
      abort=()=>reject(new DOMException('Cancelled','AbortError'));
      signal?.addEventListener('abort',abort,{once:true});
      worker.onmessage=e=>e.data?.error?reject(Error(e.data.error)):resolve(e.data.report);
      worker.onerror=e=>reject(Error(e.message||'Candidate worker failed'));
      worker.onmessageerror=()=>reject(Error('Invalid candidate worker reply'));
      worker.postMessage(payload);
    });
  } finally {
    signal?.removeEventListener('abort',abort!);
    worker.terminate();
  }
}

export function registerCandidates(table:DiscreteGroup,rules:CandidateRules,report:CandidateReport,acceptPartial=false) {
  if (report.stats.workLimitReached && !acceptPartial)
    throw Error('探索の上限に達しました。途中の候補を使う場合は明示してください。 / Set acceptPartial after inspecting the preview.');
  if (!report.rows.length) throw Error(report.stats.firstError||'条件に合う候補がありません。 / No matching rows');
  const input=generationInput(table,rules);
  const assigned=new Set(rules.variables.map(v=>v.column));
  const out=candidateCollector(table,report.mode);
  for (const item of report.rows) {
    const seed=table.candidates[item.from];
    if (!seed || item.row.length!==table.columns.length || !Number.isFinite(item.distance))
      throw Error('Invalid generated row');
    const values=item.row.map((s,i)=>{
      const col=input.columns[i];
      const value=col.kind==='material'?s:Number(s);
      if (typeof value==='number' && (!Number.isFinite(value) || plainDecimal(value)!==s))
        throw Error('Optical precision mismatch at '+col.key);
      if ((!assigned.has(col.key) || col.kind==='material') && value!==seed.values[i])
        throw Error('Linked table mismatch at '+col.key);
      return value;
    });
    out.add(values,seed.id);
  }
  const result=out.finish();
  // Save the authored decimal strings, including zeros, for repeat editing.
  result.generator=structuredClone(input.rules);
  return result;
}
