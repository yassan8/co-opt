// A single same-origin event loop owns the WebView2 slot. Workers,
// macOS and older runtimes continue to use the app-local protocol. Only
// deterministic packets can retry on timeout. Stateful jobs never do.
type Slot = (name:string, bytes:Uint8Array) => Uint8Array | null;
const signature = new TextEncoder();
// Never retry operations that own or advance a solver session. This subset
// computes only from its packet and is also allowlisted on the Rust side.
const numericalCalls = new Set([
  'OptimizerLoop.trial',
  'OptimizerLoop.bounded_step',
  'OptimizerLoop.difference_columns',
  'OptimizerLoop.broyden',
  'OptimizerLoop.merit',
  'OptimizerLoop.accept',
  'OptimizerLoop.better',
  'OptimizerLoop.damping',
  'OptimizerLoop.global_start_pool',
  'OptimizerLoop.global_start_choice',
  'OptimizerLoop.sqp_recovery',
  'OptimizerLoop.bounded_al',
  'OptimizerLoop.project_limits',
  'OptimizerLoop.box_qp',
  'OptimizerLoop.lm_step',
  'OptimizerLoop.predict',
  'OptimizerLoop.lm_accept',
  'OptimizerLoop.lm_damping',
  'OptimizerLoop.augmented',
  'OptimizerLoop.al_update',
  'OptimizerLoop.cd_candidates',
  'OptimizerLoop.prefer',
  'OptimizerLoop.cd_shrink',
  'OptimizerLoop.cd_done',
  'OptimizerLoop.recovery_probe',
  'OptimizerLoop.relinearize',
  'run_native_distortion_wasm_json',
  'solve_linear_system',
  'solve_spd_linear_system',
  'build_normal_equations',
  'normal_eq_matvec',
  'assemble_fd_jacobian',
  'assemble_fd_jacobian_grouped',
  'solve_qp_subproblem_unconstrained',
  'solve_qp_subproblem_kkt_equality',
  'update_trust_region_radius',
]);
const shortCalls = /^(?:intersect_|surface_normal_|batch_mat3_|transform_|advance_ray|reflect_ray|refract_ray|trace_single_ray_hit_point_with_meta$|trace_ray_batch_(?:hit_point|spot_metrics|paths)_with_meta$|trace_fan_bounds_with_meta$|fan_best_focus$|longitudinal_fan$|chromatic_offsets$|solve_ray_origins|solve_image_height|trace_image_height|requirement_|generate_)/;

function attach() {
  if(typeof window==='undefined'||window!==window.top)return;
  const w=window as any;
  const webview=w.chrome?.webview;
  const invoke=w.__TAURI_INTERNALS__?.invoke;
  if(!webview?.addEventListener || typeof invoke!=='function'||w.__cooptSlotRequested)return;
  w.__cooptSlotRequested=true;
  webview.addEventListener('sharedbufferreceived',(event:any)=>{
    if(event.additionalData?.cooptOptics!==1)return;
    const buffer=event.getBuffer();
    if(buffer.byteLength!==131072){webview.releaseBuffer(buffer);return;}
    const header=new Uint32Array(buffer,0,8);
    const key=new Uint8Array(buffer,32,96);
    const data=new Uint8Array(buffer,128);
    const names=new Map<string,Uint8Array>();
    let lastWake=-1;
    const wake=()=>{
      if(performance.now()-lastWake<0.5)return;
      lastWake=performance.now();
      void invoke('wake_optical_buffer').catch(()=>{});
    };
    const send:Slot=(name,input)=>{
      if(input.length>data.length||Atomics.load(header,0)===1)return null;
      const encoded=names.get(name)??signature.encode(name);
      if(encoded.length>key.length)return null;
      names.set(name,encoded);
      key.set(encoded);data.set(input);
      header[1]=encoded.length;
      header[2]=input.length;
      Atomics.store(header,0,1);
      const start=performance.now();
      let loops=0;
      while(Atomics.load(header,0)===1) {
        if((++loops&511)!==0)continue;
        const elapsed=performance.now()-start;
        if(elapsed>35)return null;
        if(elapsed>0.15)wake();
      }
      if(Atomics.load(header,0)!==2 || header[2]>data.length)return null;
      // Give returned typed arrays their own lifetime before the next request.
      return data.slice(0,header[2]);
    };
    w.__cooptOpticalSlot=send;
    window.addEventListener('pagehide',()=>{
      if(w.__cooptOpticalSlot===send) delete w.__cooptOpticalSlot;
      Atomics.store(header,0,4);
      webview.releaseBuffer(buffer);
    },{once:true});
  });
  void invoke('attach_optical_buffer').catch(()=>{ /* Portable path */ });
}
attach();

export function shortPacket(name:string, input:Uint8Array) {
  if(typeof window==='undefined'||(!shortCalls.test(name)&&!numericalCalls.has(name)))return null;
  try{
    const send:Slot|undefined=(window.top as any)?.__cooptOpticalSlot;
    return send?.(name,input)??null;
  }catch{
    return null;
  }
}
