// Match the optical worker's loader. Installed desktop workers use the native
// transport and browser/CLI workers use the bundled WASM artifact.
const scope=globalThis as any;
scope.window=scope;
scope.onmessage=async (message:MessageEvent<string>)=>{
  try {
    const {preloadRustRayTracingWasm}=await import('../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts');
    const api=await preloadRustRayTracingWasm();
    if (!api?.candidate_generation_json) throw Error('候補生成を使える計算モジュールに更新してください。 / Candidate engine unavailable');
    const report=api.candidate_generation_json(message.data);
    scope.postMessage({report:{...report,engine:api.native?'native-rust':'rust-wasm'}});
  } catch(error) {scope.postMessage({error:String((error as Error)?.message??error)});}
};
export {};
