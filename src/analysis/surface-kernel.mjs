import {lastKernelEngine,desktopKernels} from '../desktop/ipc/kernel-runtime.ts';

export function serialize(input) {
  const text=JSON.stringify(input,(_,n)=>{
    if (typeof n==='number' && !Number.isFinite(n)) throw new Error('Non-finite surface input');
    return n;
  });
  if (!text || text.length>50*1024**2) throw new Error('Invalid surface request size');
  return text;
}
export async function invokeSurface(input,signal) {
  signal?.throwIfAborted();
  const text=serialize(input);
  const {preloadRustRayTracingWasm}=await import('../../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts');
  const kernel=await preloadRustRayTracingWasm();
  return runSerialized(text,kernel,signal);
}
export function invokeSurfaceSync(input,kernel) {
  return runSerialized(serialize(input),kernel);
}
// Internal use with the result of serialize(), including the exact merit cache key.
export function runSerialized(text,kernel,signal) {
  if (!kernel?.surface_v1_wasm_json) throw new Error('UNSUPPORTED_API_VERSION / Missing Rust surface v1 kernel');
  signal?.throwIfAborted();
  const answer=kernel.surface_v1_wasm_json(text);
  const backend=lastKernelEngine();
  if (desktopKernels() && backend!=='native-rust') throw new Error('Native surface kernel required in Desktop');
  signal?.throwIfAborted();
  return readSurfaceAnswer(answer,backend);
}
export function readSurfaceAnswer(answer,backend) {
  if (!answer?.ok || answer.version!==1) {
    const issue=answer?.error??{code:'INVALID_RESPONSE',message:'Missing surface result'};
    const message=[issue.code,issue.surfaceId,issue.rayId!=null?'ray '+issue.rayId:null,issue.path,issue.message].filter(Boolean).join(' / ');
    throw Object.assign(new Error(message),issue,{message,diagnostic:issue});
  }
  return {backend,result:answer.result};
}
