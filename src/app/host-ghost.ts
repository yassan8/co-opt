import {invokeHostJob} from '../desktop/ipc/native-kernels';
import {ghostPasses, type GhostUpdate} from '../../analysis/ghost-passes';

export function runHostGhost(input:unknown, send:(event:GhostUpdate)=>void, stopped:()=>boolean) {
  return ghostPasses(input, async request=>{
    const key=await invokeHostJob('GhostAccumulator.new',request);
    return {
      partitioned:()=>invokeHostJob('GhostAccumulator.partitioned',key),
      async advance_to(end,notify) {
        await invokeHostJob('GhostAccumulator.advance_to',key,end);
        notify(end,end,false);
      },
      snapshot:()=>invokeHostJob('GhostAccumulator.snapshot',key),
      free:()=>invokeHostJob('release',key),
    };
  },send,stopped);
}
