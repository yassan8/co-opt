import { imageSpaceRequest } from './image-space.mjs';
import { primaryTraceRows } from '../../data/optical-subsystems.ts';
import { preloadRustRayTracingWasm } from '../../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts';
import { captureValue } from '../commands/workflow-capture.mjs';
import { selectDesignConfiguration } from './configurations.mjs';
import { inspectSavedDesign, ANALYSIS_API_VERSION } from './saved-design-wavefront.ts';
import { calculatorInput, calculators, validateCalculator } from './calculator-schema.mjs';

// Bind the original saved rows after validation. A caller may not substitute
// an optical prescription by placing a second model in the parameters.
export async function runSavedCalculator(model, conditions, identity, signal) {
  const input=calculatorInput.parse(conditions);
  const config=selectDesignConfiguration(model,input.configurationId);
  const opticalSystemRows=primaryTraceRows(config) ?? config.opticalSystem;
  if (!opticalSystemRows?.length) throw new Error('No sequential optical prescription.');
  validateCalculator(input,opticalSystemRows,config.object);
  const info=await inspectSavedDesign(model,identity);
  const selected=info.configurations.find(c=>String(c.configurationId)===String(config.id));
  const client=await import('../desktop/ipc/client.ts');
  await preloadRustRayTracingWasm();
  signal?.throwIfAborted();
  const {parameters,request:options}=imageSpaceRequest(config.systemData,input.name,input.parameters);
  const request={...options,opticalSystemRows,objectRows:config.object,sourceRows:config.source};
  if (input.name==='spot') {
    const { prepareSpotSeries }=await import('../../evaluation/spot-input.ts');
    request.raySeries=await prepareSpotSeries(request);
    if (!request.raySeries.length) throw new Error('Expected at least one saved field.');
  }
  const output=await client[calculators[input.name]](request);
  signal?.throwIfAborted();
  if (output==null) throw new Error('Calculator returned no data.');
  return {
    apiVersion:ANALYSIS_API_VERSION,model:{...identity,...selected},
    conditions:{...input,parameters,configurationId:config.id},result:captureValue(output),
  };
}
