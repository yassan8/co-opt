import { solveRcwaVerified, type RcwaInput } from './rcwa-grating.ts';
self.onmessage=(event:MessageEvent<{id:number;input:RcwaInput}>)=>{
  const {id,input}=event.data;
  try { self.postMessage({id,result:solveRcwaVerified(input)}); }
  catch(error){self.postMessage({id,error:error instanceof Error?error.message:String(error)});}
};
