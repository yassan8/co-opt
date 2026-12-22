// A coordinate is a whole catalog row, never one of its cells.
export type Point = number[];
export type GroupSearchSettings = {
  strategy: 'sensitivity' | 'exhaustive';
  maxChanges: number;
  maxCandidates: number;
  probes: number;
  passes: number;
  iterations?: number;
};
export const defaultGroupSearch: GroupSearchSettings = {
  strategy:'sensitivity',maxChanges:2,maxCandidates:12,probes:32,passes:1,
};

export function groupSearchSettings(input?: Partial<GroupSearchSettings>):GroupSearchSettings {
  const s={...defaultGroupSearch,...input};
  if (!['sensitivity','exhaustive'].includes(s.strategy)) throw Error('Invalid group search strategy');
  function check(name:string,v:number,lo:number,hi:number) {
    if (!Number.isInteger(v) || v<lo || v>hi) throw Error(name+' · '+lo+' … '+hi);
  }
  check('同時変更数 / maxChanges',s.maxChanges,1,8);
  check('候補数 / maxCandidates',s.maxCandidates,1,512);
  check('感度測定数 / probes',s.probes,1,512);
  check('交換の反復 / passes',s.passes,1,8);
  if (s.iterations!==undefined) check('再最適化の反復 / iterations',s.iterations,0,1000);
  return s;
}

// Signed changes of the original observables are used only for screening.
// A one-sided violation of zero does not imply a zero sensitivity.
export type Reading = {
  value:number; target:number; tol:number; op:string; weight:number; hard:boolean;
};
export type Assessment = {
  score:number; violation:number; feasible:boolean; readings:Reading[];
};
export type Probe = {axis:number; row:number; result?:Assessment};
type Change = {axis:number; row:number};
export type Proposal = {changes:Change[]; estimate?:number; penalty?:number};
export function pointAt(start:Point,proposal:Proposal) {
  const x=start.slice();
  for (const {axis,row} of proposal.changes) x[axis]=row;
  return x;
}

export function alternativeCount(sizes:number[],width:number) {
  const counts=new Array(width+1).fill(0);
  counts[0]=1;
  for (const size of sizes) for(let i=width;i>0;i--)
    counts[i]=Math.min(Number.MAX_SAFE_INTEGER,counts[i]+counts[i-1]*(size-1));
  return Math.min(Number.MAX_SAFE_INTEGER,counts.slice(1).reduce((a,b)=>a+b,0));
}

export function exhaustiveAlternatives(sizes:number[],start:Point,s:GroupSearchSettings) {
  const count=alternativeCount(sizes,s.maxChanges);
  if (count>s.maxCandidates)
    throw Error('全列挙に必要な候補数 / Exhaustive search requires maxCandidates ≥ '+count);
  const results:Proposal[]=[];
  function visit(from:number,changes:Change[]) {
    if (changes.length>=s.maxChanges) return;
    for (let i=from;i<sizes.length;i++) for (let j=0;j<sizes[i];j++) {
      if (j===start[i]) continue;
      const more=changes.concat({axis:i,row:j});
      results.push({changes:more});
      visit(i+1,more);
    }
  }
  visit(0,[]);
  return results;
}

// Spread the probe budget across the table, including both ends. Change
// the offset on later passes so a large catalog need not use the same slice.
export function probeRows(size:number,current:number,budget:number,pass:number) {
  const n=size-1;
  if (!n) return [];
  const count=Math.min(n,budget);
  return Array.from({length:count},(_,i)=>{
    const j=((count===1?0:Math.round(i*(n-1)/(count-1)))+pass)%n;
    return j<current?j:j+1;
  });
}

function predict(base: Assessment | undefined, changes: Probe[]): Proposal {
  const proposal:Proposal={changes:changes.map(({axis,row})=>({axis,row}))};
  if (changes.length===1 && changes[0].result) {
    const {score,violation}=changes[0].result;
    return {...proposal,estimate:score,penalty:violation};
  }
  if (!base || changes.some(c=>!c.result || c.result.readings.length!==base.readings.length)) return proposal;
  let estimate=0,penalty=0;
  for (const [i,r] of base.readings.entries()) {
    let y=r.value;
    for(const c of changes) y+=c.result!.readings[i].value-r.value;
    const d=y-r.target;
    const miss=Math.max(0,(r.op==='<='?d:r.op==='>='?-d:Math.abs(d))-r.tol);
    estimate+=r.weight*miss;
    if (r.hard) penalty+=miss;
  }
  if (!Number.isFinite(estimate+penalty)) return proposal;
  return {...proposal,estimate,penalty};
}

function compare(a:Proposal,b:Proposal) {
  return (a.penalty??Infinity)-(b.penalty??Infinity) ||
    (a.estimate??Infinity)-(b.estimate??Infinity) || a.changes.length-b.changes.length;
}

// Retain a beam per exchange order. Do not prune a worsening single
// substitution before considering it in a simultaneous exchange.
export function screenAlternatives(base:Assessment | undefined, batches:Probe[][], s:GroupSearchSettings) {
  const width=Math.min(s.maxChanges,batches.length);
  const beam=Math.max(24,Math.min(512,2*s.maxCandidates));
  type State={items:Probe[];proposal:Proposal};
  const byOrder:State[][]=Array.from({length:width+1},()=>[]);
  byOrder[0]=[{items:[],proposal:{changes:[]}}];
  const sort=(x:State,y:State)=>compare(x.proposal,y.proposal);
  for (const [axis,probes] of batches.entries()) {
    for (let k=Math.min(width,axis+1);k>0;k--) {
      const choices=byOrder[k];
      for (const prev of byOrder[k-1]) {
        for(const p of probes) {
          const items=[...prev.items,p];
          choices.push({items,proposal:predict(base,items)});
        }
        if (choices.length>beam*2) { choices.sort(sort); choices.length=beam; }
      }
      choices.sort(sort);
      if (choices.length>beam) choices.length=beam;
    }
  }
  return byOrder.slice(1).flat().sort(sort).slice(0,s.maxCandidates).map(c=>c.proposal);
}

// With multistart, use a repeatable sample without replacement instead of
// favoring the first catalog rows. A complete probe set retains table order.
export function seededProbes(size:number,current:number,budget:number,seed:number,axis:number,pass:number) {
  const rows=Array.from({length:size-1},(_,i)=>i<current?i:i+1);
  if (budget>=rows.length) return rows;
  let state=(seed^Math.imul(axis+1,0x9e3779b1)^Math.imul(pass+1,0x85ebca6b))>>>0;
  for (let i=0;i<budget;i++) {
    state=(Math.imul(state,1664525)+1013904223)>>>0;
    const j=i+Math.floor(state/4294967296*(rows.length-i));
    [rows[i],rows[j]]=[rows[j],rows[i]];
  }
  return rows.slice(0,budget);
}

// A categorical Hamming distance treats a complete row as one step, no
// matter how many columns it contains. This temporary potential only picks
// the next starting neighborhood. It never enters merit or acceptance.
export function restartCost(mode:'escape'|'multistart',score:number,point:Point,centers:Point[],
  width:number,height:number,seed:number) {
  if (centers.some(p=>p.every((r,i)=>point[i]===r))) return Infinity;
  if (mode==='multistart') {
    let x=seed>>>0;
    for (const r of [centers.length,...point]) {
      x=Math.imul(x^(r+1),0x45d9f3b);
      x=Math.imul(x^(x>>>16),0x45d9f3b);
      x^=x>>>16;
    }
    return (x>>>0)/4294967296;
  }
  return centers.reduce((sum,c)=>{
    const distance=c.reduce((d,r,i)=>d+Number(r!==point[i]),0);
    return sum+height*Math.exp(-distance/(2*width*width));
  },score);
}
