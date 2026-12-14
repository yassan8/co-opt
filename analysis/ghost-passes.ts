// One sequence of whole, wavelength-integrated exposures. The Web worker
// uses a WASM object, while the app owns a native session. In either case
// expose only completed passes when the user stops a continuous run.
type Progress = (done:number,total:number,estimated:boolean)=>void;
type GhostJob = {
  partitioned(): boolean | Promise<boolean>;
  advance_to(end:number, callback:Progress): void | Promise<void>;
  snapshot(): any;
  free(): void | Promise<void>;
};
export type GhostUpdate = {progress?:{done:number;total:number;estimated:boolean;pass:number;passes:number;completed:number};
  report?:any; final?:boolean};

export async function ghostPasses(
  data:any, create:(request:string)=>GhostJob | Promise<GhostJob>,
  send:(event:GhostUpdate)=>void, stopped=()=>false,
) {
  const {passes=1,...request}=data;
  if(!Number.isSafeInteger(passes) || passes<0) throw Error('Invalid ghost settings.');
  if(stopped()) return;
  const session=await create(JSON.stringify(request));
  try {
    let lastProgress=-Infinity, lastFrame=-Infinity;
    for(let completed=0; !stopped() && (passes===0 || completed<passes);) {
      // A partitioned integration revisits earlier passes to retain exact ranks.
      const split = completed>0 && await session.partitioned();
      const end=split ? Math.min(passes || Infinity,completed*2) : completed+1;
      if(stopped()) return;
      await session.advance_to(end,(done,total,estimated)=>{
        const now=performance.now();
        if(stopped() || (now-lastProgress<75 && !(end===passes && done===total))) return;
        lastProgress=now;
        send({progress:{done,total,estimated,pass:end,passes,completed}});
      });
      if(stopped()) return;
      completed=end;
      const final=end===passes;
      const now=performance.now();
      if(!final && now-lastFrame<100 && ![1,2,4,16,64].includes(end)) continue;
      lastFrame=now;
      const report=await session.snapshot();
      if(!stopped()) send({report,final});
    }
  } finally {
    await session.free();
  }
}
