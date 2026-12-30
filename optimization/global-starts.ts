// The host supplies the exact same bound projection, trace and score as the
// local solver. No alternative merit function or pupil lives in this module.
type Solver = Pick<typeof import('../rust-wasm/pkg/surface_origins.js').OptimizerLoop,
  'global_start_pool' | 'global_start_choice'>;
type Bound = {min?:number|null;max?:number|null};
type Measured = {
  requirementScore:number; feasible:boolean; objective:number; residuals:number[];
};
type Start<T> = {x:number[]; measured:T};
type Phase = 'initial'|'selected'|'continued';
type Summary = {
  mode:'multistart'; seed:number; spanPercent:number; phase:Phase;
  proposed:number; checked:number; usable:number; distance?:number; startScore?:number;
};

export class GlobalStarts {
  private ids:string[]=[];
  private origin:number[]=[];
  private best:number[]=[];
  private scales=new Float64Array();
  private history:number[][]=[];
  private readonly core:Solver;
  readonly seed:number;
  readonly spanPercent:number;
  round=0;
  summary:Summary;

  constructor(core:Solver,seed=42,spanPercent=15){
    if (typeof core?.global_start_pool!=='function' || typeof core?.global_start_choice!=='function')
      throw new Error('Global Search requires the co-opt Rust solver');
    if (!Number.isInteger(seed)||seed<0||seed>0xffffffff || !(spanPercent>0 && spanPercent<=100))
      throw new Error('Global Search requires a 32-bit seed and span in (0,100] percent');
    this.core=core;
    this.seed=seed;
    this.spanPercent=spanPercent;
    this.summary=this.newSummary('initial');
  }
  private newSummary(phase:Phase):Summary {
    return {mode:'multistart',seed:this.seed,spanPercent:this.spanPercent,phase,proposed:0,checked:0,usable:0};
  }
  private remember(x:number[]){
    this.history.push(x.slice());
    if(this.history.length>32)this.history.shift();
  }
  // Keep the same order and physical scales even as radii change across fits.
  begin(ids:string[],x:number[],scales:number[]){
    this.summary=this.newSummary(this.round?'continued':'initial');
    if(this.round){
      if(ids.length!==this.ids.length||ids.some((id,i)=>id!==this.ids[i]))
        throw new Error('Design variables changed between global fits');
      return;
    }
    this.ids=ids.slice();
    this.origin=x.slice();
    this.best=x.slice();
    this.scales=Float64Array.from(scales);
    this.remember(x);
  }
  // Advance the deterministic seed without recording invalid coordinates.
  reject(){ ++this.round; }
  finish(x:number[],won:boolean){
    if(x.length!==this.ids.length || !x.every(Number.isFinite))
      throw new Error('Invalid global fit result');
    this.remember(x);
    if(won)this.best=x.slice();
    ++this.round;
  }
  async choose<T extends Measured>(
    bounds:Bound[],hard:boolean,
    project:(x:number[])=>Promise<number[]|null>, trace:(x:number[])=>Promise<T|null>,
    checkpoint:()=>Promise<void>,
  ):Promise<Start<T>|null>{
    const n=this.ids.length;
    if (!this.round||!n) return null;
    const pool=this.core.global_start_pool(Float64Array.from(this.origin),Float64Array.from(this.best),this.scales,
      Float64Array.from(bounds.flatMap(b=>[b.min??-Infinity,b.max??Infinity])),this.spanPercent/100,
      Uint32Array.of(this.round,this.seed));
    const choices:Start<T>[]=[];
    const prior=Float64Array.from(this.history.flat().concat(this.best));
    this.summary.proposed=pool.length/n;
    for (let i=0;i<pool.length && choices.length<3;i+=n) {
      await checkpoint();
      const x=await project(Array.from(pool.subarray(i,i+n)));
      if(!x || x.length!==n || !x.every(Number.isFinite))continue;
      // A projection may collapse many proposals onto exactly the same face.
      if(choices.some(c=>c.x.every((v,j)=>v===x[j])))continue;
      const moved=this.core.global_start_choice(this.scales,prior,Float64Array.from(x),Float64Array.of(0));
      if(!moved.length)continue;
      ++this.summary.checked;
      const measured=await trace(x);
      if(!measured||(hard&&!measured.feasible)||!Number.isFinite(measured.requirementScore)
        ||!Number.isFinite(measured.objective)||!measured.residuals.every(v=>Number.isFinite(v)&&Math.abs(v)<1e8))continue;
      choices.push({x,measured});
    }
    this.summary.usable=choices.length;
    if(!choices.length)return null;
    const decision=this.core.global_start_choice(this.scales,prior,
      Float64Array.from(choices.flatMap(c=>c.x)),Float64Array.from(choices,c=>c.measured.requirementScore));
    const start=choices[decision[0]];
    if(!start)return null;
    this.summary.phase='selected';
    this.summary.distance=decision[1];
    this.summary.startScore=start.measured.requirementScore;
    this.remember(start.x);
    return start;
  }
}
