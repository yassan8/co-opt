import {usagePacket, type Identity,type UsagePacket} from './usage-schema';
export type Choice = 'ask' | 'declined' | 'granted' | 'unavailable';
export type Preference = Identity & {choice:Choice};
export type State = { choice:Choice; busy:boolean; failed:boolean };
type Send = (packet:UsagePacket)=>void;
export type Relay = { send:Send; close:()=>void };
export type Host = {
  state:()=>State;
  listen:(fn:()=>void)=>()=>void;
  decide:(allow:boolean)=>void;
  capture:()=>Send|undefined;
};
export type Owner = Window & {__cooptUsageHost?:Host};

export function getUsageHost():Host|undefined {
  if(typeof window==='undefined') return;
  try { return (window.top as Owner)?.__cooptUsageHost; }
  catch { return undefined; }
}

/** Count opening a tool separately from calculations and automatic redraws. */
export function recordToolOpen(id:string) {
  try {
    const send=getUsageHost()?.capture();
    if(!send) return;
    const packet=usagePacket(id.replace(/^analysis-/,''),undefined,'opened',0,[]);
    if(packet) send(packet);
  } catch { /* Never block an editor. */ }
}
