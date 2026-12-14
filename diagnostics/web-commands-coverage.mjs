import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {verifyExecution} from './ci/workspace-cases.mjs';

const [url, modelPath, outDir, ...only] = process.argv.slice(2);
if (!outDir) throw Error('Expected URL, singlet.json (diagnostics/web-commands-fixture.mjs), output directory');
const singlet=JSON.parse(fs.readFileSync(modelPath));
const michelson=JSON.parse(fs.readFileSync(new URL('../Examples/Michelson_Interferometer.json',import.meta.url)));
fs.mkdirSync(outDir,{recursive:true});
const browser=await chromium.launch({channel:'msedge',headless:true});
const report={browser:browser.version(),checks:[]};
const save=()=>fs.writeFileSync(path.join(outDir,'web-coverage'+(only.length?'-selected':'')+'.json'),JSON.stringify(report,null,2)+'\n');
try {
  const page=await browser.newPage();
  await page.goto(url,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.coopt?.version===1);
  const catalog=await page.evaluate(()=>window.coopt.catalog());
  const ids=catalog.analyses.flatMap(group=>group.items.map(item=>item.value));
  report.consoleCommands=catalog.console.length;
  report.analyses=ids.length;
  const job=(steps,model)=>page.evaluate(job=>window.coopt.run(job),{model,steps,timeoutMs:90000});
  async function test(name, check) {
    if(only.length && !only.includes(name))return;
    try { const info=await check(); report.checks.push({name,ok:true,...info}); }
    catch(error){ report.checks.push({name,ok:false,error:String(error.message)}); }
    console.log(report.checks.at(-1));save();
  }
  for(const id of ids) await test(id,async()=>{
    const data=await page.evaluate(async ({id,model})=>{
      const response=await window.coopt.run({model,timeoutMs:90000,steps:[
        {op:'command',text:'OPTION PUPIL 32'},{op:'analyze',name:id,
          options:id==='chromatic-focus'?[{target:{css:'input[type=number]',index:1},value:1.5}]:[]}]});
      if(!response.ok)throw Error(response.error);
      const {plots,tables,responses}=response.results[1].data;
      const numeric = value => typeof value==='number' ? Number.isFinite(value) :
        Array.isArray(value) ? value.some(numeric) : !!value && typeof value==='object' &&
        (value.__cooptBinary===1 ? value.base64?.length>0 : Object.values(value).some(numeric));
      const {computeLabel,execution}=response.results[1].data;
      return {computeLabel,execution,plots:plots.length,tables:tables.length,responses:responses.length,numeric:
        plots.some(p=>p.data.some(series=>[series.x,series.y,series.z].some(numeric))) ||
        responses.some(r=>numeric(r.result)) || tables.some(t=>t.some(row=>row.some(cell=>/^-?\d+(\.\d+)?$/.test(cell))))};
    },{id,model:id==='coherent-interferometer'?michelson:singlet});
    verifyExecution(id,data);
    assert.equal(data.execution.nativeRust,false,'Web returned a native kernel');
    assert.ok(data.numeric,JSON.stringify(data)); return data;
  });
  await test('design',async()=>{
    const r=await job([{op:'command',text:'TIT "Web singlet"'},{op:'command',text:'LIS'},
      {op:'operand',name:'EFL',parameters:{param3:'Y'}},{op:'compute',name:'opd-rms',parameters:{gridSize:33,wavelengthUm:.55,objectIndex:0}},
      {op:'save'}],singlet);
    assert.ok(r.ok,r.error); assert.ok(r.results[1].data.length);assert.ok(Number.isFinite(Number(r.results[2].data)));assert.ok(r.results[4].data.configurations);assert.ok(Number.isFinite(r.results[3].data.rmsWaves));
    return {efl:r.results[2].data,rmsWaves:r.results[3].data.rmsWaves};
  });
  await test('optimize',async()=>{
    const r=await job([{op:'optimize'},{op:'save'}],singlet);
    assert.ok(r.ok,r.error);
    const rows=r.results[1].data.configurations.configurations[0].opticalSubsystems[0].rows;
    const radius=Number(rows[1].radius);assert.ok(Math.abs(radius-50)>1e-4,'Variable radius unchanged');assert.ok(Math.abs(Number(rows[2].radius)+radius)<1e-6);
    const execution=verifyExecution('optimize',r.results[0].data);
    return {execution,radiusMm:radius,linkedRadiusMm:Number(rows[2].radius)};
  });
  await test('file-formats',async()=>{
    const exported=await job([{op:'export',format:'zmx'}],singlet);
    assert.ok(exported.ok,exported.error);
    const text=exported.results[0].data.text; assert.match(text,/SURF/);
    const imported=await job([{op:'import',name:'test.zmx',text},{op:'save'}]);
    assert.ok(imported.ok,imported.error);
    assert.ok(imported.results[0].data.surfaces>=4);
    const formats=await page.evaluate(async model=>{
      const r=await window.coopt.run({model,steps:[{op:'export',format:'solid-stl'},{op:'export',format:'fcstd'}]});
      if(!r.ok)throw Error(r.error);
      return r.results.map(({data})=>({format:data.format,bytes:data.bytes,solids:data.solids,triangles:data.triangles,
        signature:data.content.base64?.slice(0,4)}));
    },singlet);
    assert.ok(formats.every(f=>f.solids>0 && f.triangles>0 && f.bytes>84));
    assert.equal(formats[1].signature,'UEsD');
    return {formats,importedSurfaces:imported.results[0].data.surfaces};
  });
  await test('json-panel',async()=>{
    await page.goto(new URL('?commands',url).href);
    const request=page.locator('#coopt-json-request'),result=page.locator('#coopt-json-result');
    await request.fill('{"op":"command","text":"LIS"}'); await page.locator('#coopt-json-run').click();
    await page.waitForFunction(()=>!!document.querySelector('#coopt-json-result')?.value);
    const output=JSON.parse(await result.inputValue());assert.ok(output.ok,output.error);assert.ok(output.results[0].data.length);
    const waitDownload=page.waitForEvent('download');
    await page.locator('.command-json__tools button').last().click();
    const download=await waitDownload;
    const bytes=fs.readFileSync(await download.path(),'utf8');
    assert.deepEqual(JSON.parse(bytes),output);
    return {download:download.suggestedFilename(),lines:output.results[0].data.length};
  });
  await test('submit-take',async()=>{
    const {id}=await page.evaluate(()=>window.coopt.submit({op:'catalog'}));
    await page.waitForFunction(id=>window.coopt.status(id).state==='complete',id);
    const {result,after}=await page.evaluate(id=>({result:window.coopt.take(id),after:window.coopt.status(id)}),id);
    assert.ok(result.ok && result.results[0].data.calculators.includes('opd-rms'));
    assert.equal(after.state,'unknown');
  });
  await test('queue',async()=>{
    const {a,b,c,frames}=await page.evaluate(async()=>{
      const [a,b,c]=await Promise.all([window.coopt.run({op:'view',name:'bogus'}),
        window.coopt.run({op:'native',name:'read_text_file'}),window.coopt.run({op:'catalog'})]);
      return {a,b,c,frames:document.querySelectorAll('iframe[aria-hidden="true"]').length};
    });
    assert.ok(!a.ok && !b.ok && c.ok); assert.equal(frames,0);
  });
  report.passed=report.checks.length>0 && report.checks.every(c=>c.ok); save();assert.ok(report.passed);
} finally { await browser.close(); }
