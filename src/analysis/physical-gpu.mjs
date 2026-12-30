// The Rust core prepares f64 phase differences, validates a sample of the
// complex field and combines wavelengths. The browser only transports typed
// buffers to the same fixed WGSL entry point as the Metal/Vulkan host.
import shader from '../../rust-shared/surface_v1/physical/wave.wgsl?raw';
import filmShader from '../../rust-shared/surface_v1/physical/film.wgsl?raw';
import {invokeSurface} from './surface-kernel.mjs';

async function dispatch(queue) {
  const adapter=await navigator.gpu.requestAdapter({powerPreference:'high-performance'});
  if (!adapter || adapter.info?.isFallbackAdapter===true) throw Error('No hardware adapter');
  const device=await adapter.requestDevice();
  try {
    const film=queue[0]?.kind==='film';
    const module=device.createShaderModule({code:film?filmShader:shader,label:film?'Dielectric layers':'Pupil Jones matrix'});
    const pipeline=await device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:film?'multilayer':'propagate'}});
    const result=[];
    for (const {packet,count,kind} of queue) {
      const size=count*(film?4:8)*4;
      if(film){
        const [nx,ny,media]=packet;
        if(kind!=='film'||nx*ny!==count||count>65536||media>130||media<2||
           packet.length!==4+ny+2*media*nx)throw Error('Invalid film job');
      }else if (kind!=='wave'||packet.length<20 || packet.length!==8+12*packet[1] || packet[1]>65536 ||
          packet[0]**2!==count || count>257**2) throw Error('Invalid wave job');
      device.pushErrorScope('validation');
      const input=device.createBuffer({size:packet.byteLength,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
      const output=device.createBuffer({size,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});
      const buffer=device.createBuffer({size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
      try {
        device.queue.writeBuffer(input,0,packet);
        const encoder=device.createCommandEncoder();
        const pass=encoder.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0,device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[
          {binding:0,resource:{buffer:input}},{binding:1,resource:{buffer:output}}
        ]}));
        pass.dispatchWorkgroups(Math.ceil(count/64));
        pass.end();
        encoder.copyBufferToBuffer(output,0,buffer,0,size);
        device.queue.submit([encoder.finish()]);
        const validation=await device.popErrorScope();
        if (validation) throw Error(validation.message);
        await buffer.mapAsync(GPUMapMode.READ);
        result.push(new Float32Array(buffer.getMappedRange()).slice());
        buffer.unmap();
      } finally { input.destroy();output.destroy();buffer.destroy(); }
    }
    return result;
  } finally {device.destroy();}
}

// Only called in the dedicated worker. No callbacks are left on a user page,
// and the public JSON request cannot inject unverified GPU results.
export async function invokePhysicalWorker(request) {
  if (request.validateOnly || (request.angleMap??request.waveMap)?.engine==='cpu' || !navigator.gpu) return invokeSurface(request);
  const queue=[];
  try {
    self.cooptPhysicalWave=(packet,count,kind='wave')=>{queue.push({packet,count,kind});return null;};
    const first=await invokeSurface(request);
    if (!first.result?.waveMap?.pending&&!first.result?.angleMap?.pending) return first;
    let gpu=[];
    let error;
    try {gpu=await dispatch(queue);}
    catch(e){error=String(e?.message??e).slice(0,200);}
    let i=0;
    self.cooptPhysicalWave=(_packet,count,kind='wave')=>error || (queue[i]?.count===count&&queue[i]?.kind===kind ? gpu[i++] : 'Inconsistent GPU plan');
    return await invokeSurface(request);
  } finally {delete self.cooptPhysicalWave;}
}
