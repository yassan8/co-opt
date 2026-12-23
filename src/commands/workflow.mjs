import { imageSpaceRequest } from '../analysis/image-space.mjs';
import { openSurfaceProject, saveSurfaceProject, checkSurfaceRow } from '../analysis/surface-contract.mjs';
import { savedOperations } from '../analysis/operation-schema.mjs';
import { WIN_ANALYSIS_ITEMS } from '../app/analysis-menu';
import { buildAllDataForExport, importWebPrescription } from '../../ui/toolbar-handlers';
import { activateConfiguration } from '../../ui/configuration-handlers';
import { primaryTraceRows } from '../../data/optical-subsystems';
import { isCurrentProject } from '../../data/project-format';
import { controls, locate, renderFrame, runView, setControl, snapshot, until } from './workflow-view.mjs';
import {catalog, calculators} from './web-api.mjs';
import {runSavedAnalysis} from '../analysis/saved-design.mjs';
import {captureValue} from './workflow-capture.mjs';

const analysisIds = new Set(WIN_ANALYSIS_ITEMS.map(a => a.value));

const timeoutDefault = 120000;

async function load(model) {
  model=openSurfaceProject(model);
  if (!isCurrentProject(model)) throw new Error('Invalid co-opt project');
  const ok = await window.__loadAllDataObjectIntoApp(structuredClone(model), {filename:'command-project.json'});
  if (!ok) throw new Error('Project could not be loaded');
  await until(() => String(window.loadSystemConfigurations?.()?.activeConfigId) === String(model.configurations.activeConfigId),
    'active configuration', timeoutDefault);
}

function design(id, name, parameters) {
  const system = window.loadSystemConfigurations();
  const config = system.configurations.find(c => String(c.id) === String(id ?? system.activeConfigId));
  if (!config) throw new Error('No matching configuration: ' + id);
  const opticalSystemRows=primaryTraceRows(config) ?? config.opticalSystem ?? [];
  opticalSystemRows.forEach(checkSurfaceRow);
  return { ...imageSpaceRequest(config.systemData,name,parameters).request, opticalSystemRows,
    objectRows: config.object ?? [], sourceRows: config.source ?? [] };
}

function edit(project, patch) {
  if (!Array.isArray(patch) || !patch.length) throw new Error('Expected JSON Patch operations');
  for (const {op, path, value} of patch) {
    if (typeof path !== 'string' || !path.startsWith('/')) throw new Error('Expected JSON Pointer');
    const keys = path.slice(1).split('/').map(k=>k.replaceAll('~1','/').replaceAll('~0','~'));
    if (keys.some(k=>['__proto__','prototype','constructor'].includes(k))) throw new Error('Invalid property');
    const last = keys.pop();
    const parent = keys.reduce((obj,key) => {
      if (!obj || !Object.hasOwn(obj,key)) throw new Error('No such path: ' + path);
      return obj[key];
    },project);
    if (!parent || typeof parent !== 'object') throw new Error('Invalid patch target');
    if (op !== 'add' && !Object.hasOwn(parent,last)) throw new Error('No such path: ' + path);
    if (op === 'test') { if (JSON.stringify(parent[last]) !== JSON.stringify(value)) throw new Error('Patch test failed: '+path); }
    else if (op === 'remove') { if (Array.isArray(parent)) parent.splice(index(),1); else delete parent[last]; }
    else if (op === 'replace') parent[last]=value;
    else if (op === 'add') {if (Array.isArray(parent)) parent.splice(last==='-'?parent.length:index(),0,value);else parent[last]=value;}
    else throw new Error('Unknown patch operation: '+op);
    function index() { if (!/^(0|[1-9]\d*)$/.test(last) || Number(last)>parent.length) throw new Error('Invalid array index'); return Number(last); }
  }
}

export async function runWorkflow(job, options) {
  const timeout = job.timeoutMs ?? timeoutDefault;
  if (!Number.isFinite(timeout) || timeout <= 0) throw new Error('Invalid timeoutMs');
  if (job.model || job.steps.some(step => !Object.hasOwn(savedOperations, step.op) || !step.model)) {
    await until(()=>window.__loadAllDataObjectIntoApp && window.loadSystemConfigurations && window.__cooptConsoleCommand, 'co-opt application', timeout);
  }
  if (job.model) await load(job.model);
  const frame = document.createElement('iframe');
  // Like a visible MDI pane, this frame is created by co-opt and owns
  // its analysis page. WKWebView only exposes invoke in the main frame.
  frame.setAttribute('data-coopt-window','workflow');
  frame.setAttribute('aria-hidden','true');
  frame.tabIndex = -1;
  Object.assign(frame.style,{position:'fixed',left:'-15000px',top:'0',width:'1400px',height:'920px',border:'0'});
  let doc = document;
  const results = [];
  const files = Object.create(null);
  const view = async name => {
    if (name === 'main') {doc=document;frame.remove();return;}
    const query = analysisIds.has(name) || name === 'system-data' ? {coopt_analysis_window:'1',coopt_analysis:name} :
      ({render:{coopt_render_window:'1'},optimize:{coopt_optimize_window:'1'},settings:{coopt_settings_window:'1'}})[name];
    if (!query || typeof query !== 'object') throw new Error('Unknown view: ' + name);
    if (!frame.isConnected) document.body.append(frame);
    doc=await renderFrame(frame,query,timeout);
  };
  try {
    for (const [index,step] of job.steps.entries()) {
      try {
        let data;
        switch(step.op) {
        case 'catalog': data=catalog(); break;
        case 'design-intent': {
          const {optimizeDesignBrief} = await import('./design-brief-optimization.mjs');
          data = await optimizeDesignBrief(step.requirements, options.signal);
          break;
        }
        case 'compute': {
          if (!Object.hasOwn(calculators,step.name)) throw Error('Unknown calculator: '+step.name);
          const client=await import('../desktop/ipc/client.ts');
          data=captureValue(await client[calculators[step.name]](design(step.configurationId, step.name, step.parameters)));
          break;
        }
        case 'surface':
        case 'inspect':
        case 'calculate':
        case 'spot-rms':
        case 'wavefront-rms':
        case 'mtf': {
          data = await runSavedAnalysis({
            op: step.op, conditions: step.conditions, model: step.model ?? buildAllDataForExport(),
          }, {}, { ...options, timeoutMs: job.timeoutMs });
          break;
        }
        case 'import': {
          if (typeof step.name !== 'string' || !/\.(zmx|otx|json)$/i.test(step.name)) throw Error('Expected a .json, .zmx or .otx file');
          const file = new File([typeof step.base64 === 'string' ? Uint8Array.from(atob(step.base64), c=>c.charCodeAt(0)) : step.text],step.name);
          if (typeof step.text !== 'string' && typeof step.base64 !== 'string') throw Error('Expected text or base64');
          if (/\.json$/i.test(file.name)) {
            await load(JSON.parse(await file.text())); data={name:file.name}; break;
          }
          data=await importWebPrescription(file); break;
        }
        case 'export': {
          if (step.format === 'json') { data=saveSurfaceProject(buildAllDataForExport()); break; }
          design(step.configurationId);
          if (step.format === 'zmx') {
            const {opticalSystemRows,sourceRows,objectRows}=design(step.configurationId);
            const {generateZMXText}=await import('../../import-export/zemax-export.ts');
            data={format:'zmx',text:generateZMXText(opticalSystemRows,{sourceRows,objectRows})}; break;
          }
          if (!['surface-stl','solid-stl','fcstd'].includes(step.format)) throw Error('Unknown export format');
          await view('render');
          const draw = await until(()=>locate(doc,'[data-coopt-action="render-3d"]'),'3D layout',timeout);
          const win = doc.defaultView;
          let operation;
          win.__cooptAnalysisTrack = promise => {operation=promise;};
          try { draw.click(); await operation; } finally { delete win.__cooptAnalysisTrack; }
          const {generateOpticalSceneStl}=await import('../../import-export/stl-export.ts');
          const scene=win.scene ?? win.getScene?.();
          const opticalSystemRows=win.getOpticalSystemRows(win.tableOpticalSystem);
          const mesh=generateOpticalSceneStl(scene,{binary:step.format!=='fcstd',opticalSystemRows,solid:step.format!=='surface-stl'});
          const blob=step.format==='fcstd' ? (await (await import('../../import-export/freecad-export.ts')).generateFreeCadDocument(mesh.solidMeshes)).data : new Blob([mesh.data]);
          const bytes=new Uint8Array(await blob.arrayBuffer());
          data={format:step.format,bytes:bytes.length,triangles:mesh.triangleCount,solids:mesh.solidCount,content:captureValue(bytes)}; break;
        }
        case 'command': {
          if (typeof step.text!=='string' || !step.text.trim()) throw new Error('Expected command text');
          data=await window.__cooptConsoleCommand(step.text);
          const error=data.find(line=>line.tone==='error'); if(error) throw new Error(error.text); break;
        }
        case 'save': data=saveSurfaceProject(buildAllDataForExport());break;
        case 'discrete-groups': {
          const {groupCommand}=await import('../app/discrete-group-session');
          data=await groupCommand(step); break;
        }
        case 'edit': {
          const project=buildAllDataForExport();
          edit(project,step.patch);
          const system=project.configurations;
          const active=system.configurations.find(c=>String(c.id)===String(system.activeConfigId));
          const changed=key=>step.patch.some(p=>p.op!=='test'&&(p.path===key||p.path.startsWith(key+'/')));
          if(active&&changed('/configurations')&&!changed('/source'))project.source=active.source;
          for(const key of ['meritFunction','systemRequirements']){
            if(changed('/configurations/'+key)&&!changed('/'+key))project[key]=system[key];
          }
          await load(project);data={applied:step.patch.length};break;
        }
        case 'configure': {
          const c = window.loadSystemConfigurations().configurations.find(c=>String(c.id)===String(step.id));
          if (!c) throw new Error('Unknown configuration: '+step.id);
          await activateConfiguration(String(c.id));
          if (String(window.loadSystemConfigurations().activeConfigId)!==String(c.id)) throw new Error('Configuration switch failed');
          data={id:c.id};break;
        }
        case 'operand': {
          design(step.configurationId);
          const editor=window.meritFunctionEditor ?? (window.__cooptInitMeritFunctionEditor?.(),window.meritFunctionEditor);
          if(!editor)throw new Error('Operand editor unavailable');
          data=await editor.calculateOperandValueAsync({...step.parameters,operand:step.name,configId:step.configurationId??window.loadSystemConfigurations().activeConfigId});
          if(typeof data==='number'&&!Number.isFinite(data))throw new Error('Non-finite operand');break;
        }
        case 'view': await view(step.name);data={view:step.name};break;
        case 'controls': data=controls(doc);break;
        case 'read': data=snapshot(doc,step.images===true);break;
        case 'analyze':
        case 'optimize': {
          if(step.surfaceV1!==undefined) {
            const {op,model,pick,output,...conditions}=step;
            data=await runSavedAnalysis({op,model:model??buildAllDataForExport(),conditions},{},options);
            break;
          }
          design(step.configurationId);
          const isOpt=step.op==='optimize';
          await view(isOpt?'optimize':step.name);
          for(const entry of step.options??[]) setControl(await until(()=>locate(doc,entry.target),'option',timeout),entry.value);
          data=await runView(doc,step.runControl??'[data-coopt-action="calculate"]',timeout);
          if(isOpt) {
            const status=doc.querySelector('.optimize-progress-status');
            // A finished, infeasible group search is a reproducible result.
            // Keep its measurements and the original model available to callers.
            const result=data.responses.find(r=>r.command==='optimize')?.result?.discrete;
            const recorded=result && ((result.status==='infeasible' && status?.dataset.optimizeState==='done') ||
              (result.status==='time-limit' && status?.dataset.optimizeState==='stopped'));
            if (!status?.classList.contains('is-complete') && !recorded)
              throw new Error('Optimization did not finish: '+(status?.textContent??'unknown status')+' '+data.text.slice(-500));
          }
          break;
        }
        case 'wait': await until(()=>{const el=locate(doc,step.target);return el && (step.text===undefined||el.innerText.includes(step.text)) && (!step.enabled||!el.disabled);},'requested control',timeout);break;
        case 'set': case 'click': case 'key': case 'file': case 'pointer': {
          const el=await until(()=>locate(doc,step.target),'control '+JSON.stringify(step.target),timeout);
          const win=doc.defaultView;
          if(step.op==='set') setControl(el,step.value);
          else if(step.op==='click'){if(el.disabled)throw new Error('Disabled control');el.click();}
          else if(step.op==='key') {el.focus();for(const type of ['keydown','keyup'])el.dispatchEvent(new win.KeyboardEvent(type,{bubbles:true,cancelable:true,key:step.key,...step.modifiers}));}
          else if(step.op==='pointer'){el.dispatchEvent(new win.PointerEvent(step.event,{bubbles:true,...step.properties}));}
          else {const file=job.inputs?.[step.input];if(!file)throw new Error('Missing input file');const transfer=new win.DataTransfer();transfer.items.add(new win.File([Uint8Array.from(atob(file.base64),c=>c.charCodeAt(0))],file.name,{type:file.type??''}));el.files=transfer.files;el.dispatchEvent(new win.Event('change',{bubbles:true}));}
          break;
        }
        default: throw new Error('Unknown workflow operation: '+step.op);
        }
        if (step.pick !== undefined) {
          if (typeof step.pick !== 'string' || !step.pick.startsWith('/')) throw new Error('pick expects a JSON Pointer');
          for (const key of step.pick.slice(1).split('/').map(k=>k.replaceAll('~1','/').replaceAll('~0','~'))) {
            if (data == null || !Object.hasOwn(data,key)) throw new Error('No such result field: '+step.pick);
            data=data[key];
          }
        }
        if(step.output){if(Object.hasOwn(files,step.output))throw new Error('Duplicate output name');files[step.output]=data??null;}
        results.push({index,op:step.op,data:step.output?undefined:data??null,output:step.output});
      } catch(error) {throw new Error('Step '+(index+1)+' ('+step.op+'): '+(error?.message??error));}
    }
    return {results,files};
  } finally { frame.remove(); }
}
