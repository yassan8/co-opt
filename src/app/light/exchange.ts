// One same-origin, capability-scoped exchange. Only a random ticket is in the
// fragment. No URL, service, persistent store or window.opener carries a design.
export const protocol='co-opt.light/1';
export const linkPrefix='#coopt-light=';
export const isTicket=(s:string)=>/^[a-f0-9]{48}$/.test(s);
export function ticket(){
  return Array.from(crypto.getRandomValues(new Uint8Array(24)),n=>n.toString(16).padStart(2,'0')).join('');
}
export function channel(id:string){
  if(!isTicket(id))throw Error('Invalid co-light session');
  const bc=new BroadcastChannel(protocol+'/'+id);
  return {
    send:(type:string,body?:unknown)=>bc.postMessage({protocol,type,body}),
    listen(fn:(type:string,body:any)=>void){
      bc.onmessage=({data,origin})=>{
        if(origin===location.origin&&data?.protocol===protocol&&typeof data.type==='string')fn(data.type,data.body);
      };
    },
    close:()=>{bc.onmessage=null;bc.close();}
  };
}
type Bag=Record<string,any>;
export type Snapshot={kind:'co-light.study';version:1;configurationId:string;label:string;request:Bag};
const invalid=()=>{throw Error('Invalid co-light v1 exchange');};
function object(v:any,keys:string[]){
  if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length!==keys.length||
    keys.some(k=>!Object.prototype.hasOwnProperty.call(v,k)))invalid();
}
function fields(v:Bag,keys:string[]){
  object(v,keys);
  if(keys.some(k=>!Number.isFinite(v[k])))invalid();
}
// The receiver also validates dimensions, surfaces, sensor and clearances with
// the original Rust trace. This list is the entire permitted write surface.
export function readHousing(v:Bag){
  object(v,['version','barrel','baffles','maxInteractions','minRelativePower','seed']);
  if(v.version!==1||!Array.isArray(v.baffles)||v.baffles.length>16||
      !Number.isInteger(v.maxInteractions)||v.maxInteractions<1||v.maxInteractions>64||
      !Number.isFinite(v.minRelativePower)||v.minRelativePower<0||v.minRelativePower>=1||
      !Number.isInteger(v.seed)||v.seed<0||v.seed>0xffffffff)invalid();
  fields(v.barrel,['startMm','endMm','entranceRadiusMm','exitRadiusMm','reflectance','diffuseFraction']);
  for(const plate of v.baffles)fields(plate,['zMm','radiusMm','reflectance','diffuseFraction']);
  return structuredClone(v);
}
export function readSnapshot(d:Bag):Snapshot{
  object(d,['kind','version','configurationId','label','request']);
  const q=d.request;
  if(d.kind!=='co-light.study'||d.version!==1||typeof d.configurationId!=='string'||typeof d.label!=='string'||
     q?.version!==1||q.op!=='lightTrace'||!Array.isArray(q.surfaces)||!Array.isArray(q.spectrum)||
     !q.spectrum.length||q.validateOnly||q.baffleScan||q.summaryOnly||
     q.spectrum.some((s:Bag)=>!(Number.isFinite(s?.wavelengthNm)&&s.wavelengthNm>0&&Number.isFinite(s.weight)&&s.weight>0)))invalid();
  readHousing(q.coLight);
  return d as Snapshot;
}
