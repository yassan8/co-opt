// Identical lenses, pupil grid and focus range in Web automation and Tauri.
export function workspaceCases(catalog) {
  const ids=catalog.analyses.flatMap(group=>group.items.map(item=>item.value));
  const michelson='coherent-interferometer';
  const steps=ids.filter(id=>id!==michelson).map(name=>({
    op:'analyze',name,options:name==='chromatic-focus'?[{target:{css:'input[type=number]',index:1},value:1.5}]:[],
  }));
  return { ids,steps,michelson };
}

function numeric(v) {
  if (typeof v==='number') return Number.isFinite(v);
  if (!v || typeof v!=='object') return false;
  if (v.omitted) return v.finite>0 || !!v.dtype && v.shape.every(n=>n>0) || numeric(v.first);
  return Object.values(v).some(numeric);
}

export function verifyExecution(name, data) {
  const r = data.execution;
  const summary = data.computeLabel ?? data.text;
  const fail = reason => { throw new Error(name+' execution: '+reason+' '+JSON.stringify(r)); };
  if (!r || r.operation !== name || r.status !== 'completed' || !r.steps?.length) fail('no completed calculation');
  const gpu = r.steps.filter(step => step.accelerator != null);
  if (gpu.some(s=>s.engine!=='native-rust' || !['cubecl-cuda','cuda-cufft'].includes(s.accelerator)) ||
      r.cuda !== (gpu.length>0) || r.cubecl !== gpu.some(s=>s.accelerator==='cubecl-cuda')) fail('GPU evidence mismatch');
  for (const [key,id,label] of [['nativeRust','native-rust','Native Rust'],['rustWasm','rust-wasm','Rust-WASM']]) {
    if (r[key] !== r.steps.some(step=>step.engine===id)) fail('no evidence for '+id);
    if (r[key] && !summary.includes(label)) fail('engine missing from the visible summary');
  }
  for (const key of ['rayonWorkersObserved','webWorkersObserved']) {
    if (!Number.isSafeInteger(r[key]) || r[key]<0 || Math.max(...r.steps.map(s=>s[key]??0))!==r[key]) fail('bad '+key);
  }
  if (r.rayon !== (r.rayonWorkersObserved>0)) fail('Rayon flag disagrees with observed work');
  if (!summary.includes('Rayon') || !summary.includes('CUDA') || !summary.includes('CubeCL')) fail('summary missing');
  if (name==='psf' || name==='multi-field-psf') {
    const stages=new Set(r.steps.map(s=>s.stage));
    for(const stage of ['Wavefront (OPD)','Detector','PSF']) if(!stages.has(stage)) fail('missing '+stage);
  }
  return r;
}

export function verifyAnalysis(name,d) {
  verifyExecution(name,d);
  const numbers=d.plots.some(p=>(Array.isArray(p.data) ? p.data : [p.data.first]).some(s=>[s.x,s.y,s.z].some(numeric))) ||
    d.responses.some(r=>numeric(r.result)) ||
    d.tables.some(t=>Array.isArray(t) && t.some(row=>row.some(cell=>/^-?\d+(\.\d+)?$/.test(cell))));
  if (!numbers) throw new Error(name+' returned no numerical data');
  if (d.responses.some(r=>r.command.endsWith('-error'))) throw new Error(name+' returned a partial failure');
  if (name==='psf' && !Number.isFinite(d.responses[0]?.result.metrics?.fwhm?.average)) throw new Error('Missing PSF FWHM');
  if (name==='spot-diagram' && !Number.isFinite(d.responses[0]?.result.series?.at(-1)?.rmsUm)) throw new Error('Missing off-axis spot RMS');
}
