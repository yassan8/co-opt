import { checkTable, columnKey, groupValue, maxGroupCells, maxGroupColumns, maxGroupRows,
  type DiscreteGroup, type GroupCandidate } from './discrete-table.ts';

export type GenerationBlock = {
  columns: string[];
} & ({ rows: (string|number)[][] } | { start: number; step: number; count: number });

export type GenerationPlan = {
  base?: 'current'|'all';
  mode?: 'append'|'replace';
  blocks: GenerationBlock[];
};

function expansion(size:number,columns:number) {
  if (!Number.isSafeInteger(size) || size<1 || size>maxGroupRows || size*columns>maxGroupCells)
    throw Error('生成数の上限を超えました。 / Generation limit (4096 rows, 131072 cells)');
}

// Work in decimal units when the range has a safe integer representation.
// This preserves 0.3 as a member of a pre-existing [0.1,0.2,0.3] list.
function stepped(start:number,step:number,count:number) {
  const places=(x:number)=>{
    const [mantissa,e]=String(x).split('e');
    return Math.max(0,(mantissa.split('.')[1]?.length??0)-Number(e??0));
  };
  const unit=10**Math.max(places(start),places(step));
  const a=Math.round(start*unit), b=Math.round(step*unit);
  const exact=[a,b,b*(count-1),a+b*(count-1)].every(Number.isSafeInteger)
    && a/unit===start && b/unit===step;
  const rows=Array.from({length:count},(_,i)=>[exact?(a+i*b)/unit:start+i*step]);
  if (new Set(rows.map(row=>row[0])).size!==count) throw Error('刻み幅が小さすぎます。 / Indistinguishable steps');
  return rows;
}

// An entire block is one linked choice. Only separate blocks form products.
// Candidate identities are retained for unchanged vectors, including the
// original selection. A preview and its application run this same function.
export function generateCandidates(table:DiscreteGroup,plan:GenerationPlan):DiscreteGroup {
  checkTable(table);
  const {blocks,base='current',mode='append'}=plan;
  if (!Array.isArray(blocks) || !blocks.length || blocks.length>maxGroupColumns ||
      !['current','all'].includes(base) || !['append','replace'].includes(mode))
    throw Error('生成条件を確認してください。 / Invalid generation settings');
  const keys=table.columns.map(columnKey);
  const seeds=base==='current'?table.candidates.filter(r=>r.id===table.current):table.candidates;
  const used=new Set<string>();
  let count=seeds.length;
  const dimensions=blocks.map(block=>{
    if (!Array.isArray(block?.columns) || !block.columns.length || block.columns.length>keys.length)
      throw Error('生成する列を選択してください。 / Select generation columns');
    const at=block.columns.map(key=>{
      const i=keys.indexOf(key);
      if (i<0 || used.has(key)) throw Error('不明または重複した生成列です。 / Missing or repeated column '+key);
      used.add(key);
      return i;
    });
    let rows:(string|number)[][];
    if ('rows' in block) {
      if (!Array.isArray(block.rows) || 'step' in block || 'start' in block || 'count' in block)
        throw Error('生成表を確認してください。 / Invalid generation table');
      rows=block.rows;
    } else {
      const {start,step,count:n}=block;
      if (at.length!==1 || table.columns[at[0]].field==='material' || !Number.isFinite(start) ||
          !Number.isFinite(step) || step===0 || !Number.isSafeInteger(n) || n<1 || n>maxGroupRows)
        throw Error('数値列、開始値、刻み幅、件数を確認してください。 / Invalid range');
      rows=stepped(start,step,n);
    }
    count*=rows.length;
    expansion(count,keys.length);
    const values=rows.map(row=>{
      if (!Array.isArray(row) || row.length!==at.length)
        throw Error('連動する値の列数が一致しません。 / Incomplete generator row');
      return row.map((value,j)=>{
        if (typeof value!=='string' && typeof value!=='number') throw Error('Invalid value');
        return groupValue(table.columns[at[j]].field,String(value));
      });
    });
    return {at,values};
  });

  const collector=candidateCollector(table,mode);
  for (const seed of seeds) {
    const values=seed.values.slice();
    function append(k:number) {
      if (k<dimensions.length) {
        const {at,values:rows}=dimensions[k];
        for (const row of rows) {
          for (const [i,col] of at.entries()) values[col]=row[i];
          append(k+1);
        }
        return;
      }
      collector.add(values,seed.id);
    }
    append(0);
  }
  return collector.finish();
}

// Shared by quick generation and the exact, ranked Rust generator.
export function candidateCollector(table:DiscreteGroup,mode:'append'|'replace') {
  const existing=new Map(table.candidates.map(row=>[JSON.stringify(row.values),row]));
  const current=table.candidates.find(r=>r.id===table.current)!;
  existing.set(JSON.stringify(current.values),current);
  const candidates:GroupCandidate[]=mode==='append'?table.candidates.slice():[];
  const seen=new Set(candidates.map(r=>JSON.stringify(r.values)));
  const names=new Set(table.candidates.map(row=>row.id));
  let suffix=1;
  function add(values:GroupCandidate['values'],idBase:string) {
    const key=JSON.stringify(values);
    if (seen.has(key)) return;
    expansion(candidates.length+1,table.columns.length);
    seen.add(key);
    const found=existing.get(key);
    if (found) {candidates.push(found);return;}
    let id:string;
    do { id=idBase.slice(0,144)+' #'+suffix++; } while (names.has(id));
    names.add(id);
    candidates.push({id,values:values.slice()});
  }
  function finish():DiscreteGroup {
    if (!candidates.length) throw Error('No matching candidates');
    const result={...table,candidates,current:candidates.some(c=>c.id===table.current)?table.current:candidates[0].id};
    checkTable(result);
    return result;
  }
  return {add,finish};
}
