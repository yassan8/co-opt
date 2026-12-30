import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { mkdir, mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fixture, inputs, reference, waveCases, verifyMtf, verifyWave } from '../diagnostics/ci/references.mjs';
import { transportCases, compareResults } from '../diagnostics/surface-v1/transport-cases.mjs';
import { asCsv } from '../tools/cli/csv.mjs';

const executable = process.env.COOPT_LOCAL_RUNTIME || process.execPath;
const command = process.env.COOPT_LOCAL_ENTRY
  ? [process.env.COOPT_LOCAL_ENTRY]
  : ['--import', 'tsx', 'tools/cli/main.mjs'];
const cwd = fileURLToPath(new URL('../', import.meta.url));
const model = fileURLToPath(new URL('model.json', fixture));
const conditions = waveCases.map(row => row.conditions);

function cli(args, success = true) {
  const result = spawnSync(executable, [...command, ...args], {
    cwd, windowsHide: true, timeout: 120000, maxBuffer: 8 * 1024 ** 2, encoding: 'utf8',
  });
  assert.ifError(result.error);
  if (!success) {
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    return result.stderr;
  }
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

test('CLI writes a new CSV file, preserves inputs and rejects invalid references', async t => {
  const dir = path.join(cwd, 'node_modules/.cache');
  await mkdir(dir, { recursive: true });
  const tmp = await mkdtemp(path.join(dir, 'api test-'));
  const file = path.join(tmp, 'wave.json'), output = path.join(tmp, 'result.csv');
  t.after(async () => {
    for (const f of [file, output]) await unlink(f).catch(() => {});
    await rmdir(tmp);
  });
  await writeFile(file, JSON.stringify(conditions));
  const args = ['wavefront-rms', '--model', model, '--conditions', file, '--out', output];
  assert.equal(cli(args), '');
  const csv = await readFile(output, 'utf8');
  const rows = csv.trim().split('\r\n');
  assert.equal(rows.length, 5);
  assert.match(rows[0], /rmsWaves,rmsUm,gridSize,validSamples/);
  for (const [i, row] of rows.slice(1).entries()) {
    const fields = row.split(',');
    verifyWave(Number(fields[3]), Number(fields[6]), waveCases[i]);
    assert.equal(fields.at(-1), reference.modelSha256);
  }
  assert.match(cli(args, false), /EEXIST/);
  assert.equal(await readFile(output, 'utf8'), csv);
  const invalid = { ...conditions[0], referenceMode: 'optalix-direct' };
  assert.match(cli(['wavefront-rms', '--model', model, '--conditions', JSON.stringify(invalid)], false), /sphere radius/i);
  assert.match(cli(['inspect', '--model', model, '--out', file], false), /EEXIST/);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), conditions);
  assert.match(asCsv('inspect', {configurations:[{id:'=test', name:'a,"b"'}]}), /'=test,"a,""b"""/);
});

test('apply-coating installs one co-film export without modifying the glass, source files or an existing output',async t=>{
  const dir=path.join(cwd,'node_modules/.cache');
  await mkdir(dir,{recursive:true});
  const tmp=await mkdtemp(path.join(dir,'coat test-'));
  const a=path.join(tmp,'lens.json'),b=path.join(tmp,'coat.json'),out=path.join(tmp,'new.json');
  const back=path.join(tmp,'back.json');
  t.after(async()=>{
    for(const file of [a,b,out,back])await unlink(file).catch(()=>{});
    await rmdir(tmp);
  });
  const original=await readFile(path.join(cwd,'Examples','Multilayer AR Lens.json'),'utf8');
  const film={name:'LM',layers:[{name:'L',n:1.43,thicknessNm:75},{name:'M',n:1.72,thicknessNm:40}]};
  const conditions=JSON.stringify({op:'filmSpectrum',film,samples:[{wavelengthNm:550,angleDeg:10,nIn:1,nOut:1.44,kOut:0}]});
  await writeFile(a,original);await writeFile(b,conditions);
  const args=['apply-coating','--model',a,'--conditions',b,'--surface','S2','--reverse','--out',out];
  const r=JSON.parse(cli(args));
  assert.equal(r.surfaceIndex,2);
  assert.equal(r.layers,2);
  assert.notEqual(r.referenceR,r.installedR);
  const text=await readFile(out,'utf8');
  const group=doc=>JSON.parse(doc).configurations.configurations[0].opticalSubsystems[0].rows;
  const rows=group(text);
  assert.deepEqual(rows[1],group(original)[1]);
  assert.equal(rows[2].material,group(original)[2].material);
  assert.deepEqual(rows[2].physical.film.layers.map(l=>l.name),['M','L']);
  const result=JSON.parse(cli(['surface','--model',out,'--conditions',JSON.stringify({
    op:'filmSpectrum',surfaceIndex:2,samples:[{wavelengthNm:550,angleDeg:10}]})]));
  assert.equal(result.result.samples[0].r,r.installedR);
  const send=['export-coating','--model',out,'--surface','S2','--out',back];
  assert.match(cli(send,false),/constant incident/);
  const saved=JSON.parse(cli([...send,'--reverse']));
  assert.equal(saved.points,141);
  const exchange=JSON.parse(await readFile(back,'utf8'));
  assert.equal(exchange.samples[0].nIn,1);
  assert.equal(exchange.samples.length,saved.points);
  assert.notEqual(exchange.samples[0].nOut,exchange.samples.at(-1).nOut);
  assert.deepEqual(exchange.film.layers.map(l=>l.name),['L','M']);
  assert.match(cli([...send,'--reverse'],false),/EEXIST/);
  assert.match(cli(args,false),/EEXIST/);
  assert.equal(await readFile(out,'utf8'),text);
  assert.equal(await readFile(a,'utf8'),original);
  assert.equal(await readFile(b,'utf8'),conditions);
  assert.match(cli(args.map(x=>x==='S2'?'S0':x),false),/apply-coating|intermediate/);
});

test('CSV emits safe text and row-major numerical values from binary arrays', () => {
  const base64=Buffer.from(Float64Array.of(-1,0,1,0.25).buffer).toString('base64');
  const array={__cooptBinary:1,dtype:'Float64Array',shape:[2,2],base64};
  const csv=asCsv('calculate',{'a/b~c':'=1+1',psf:array});
  assert.match(csv,/\/a~1b~0c,'=1\+1/);
  assert.match(csv,/\/psf\/0\/0,-1\r\n\/psf\/0\/1,0/);
  assert.match(csv,/\/psf\/1\/1,0\.25/);
  assert.throws(()=>asCsv('calculate',{...array,shape:[1,2]}),/shape/);
  assert.throws(()=>asCsv('calculate',{...array,dtype:'constructor'}),/Invalid/);
});

test('stdio negotiates MCP and returns the same saved-model results as CLI', { timeout: 420000 }, async t => {
  const folder = path.join(cwd,'node_modules/.cache');
  await mkdir(folder,{recursive:true});
  const base = await mkdtemp(path.join(folder,'mcp models-'));
  const model = path.join(base,'model.json');
  const singlet = path.join(base,'singlet.json');
  const spotTriplet = path.join(base,'spot-triplet.json');
  await writeFile(model,await readFile(new URL('model.json',fixture)));
  const generated=spawnSync(process.execPath,['--import','tsx','diagnostics/web-commands-fixture.mjs',base],{cwd,windowsHide:true,encoding:'utf8'});
  assert.equal(generated.status,0,generated.stderr);
  t.after(async()=>{await unlink(model);await unlink(singlet);await unlink(spotTriplet).catch(()=>{});await rmdir(base);});
  const server = spawn(executable, [...command, 'mcp', '--root', base], {
    cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  });
  let errors = '';
  server.stderr.setEncoding('utf8').on('data', text => { errors = (errors + text).slice(-2048); });
  t.after(() => { server.stdin.end(); if (server.exitCode == null) server.kill(); });
  const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
  let id = 0;
  function send(message) {
    server.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  }
  async function request(method, params) {
    send({ id: ++id, method, params });
    const line = await lines.next();
    assert.ok(!line.done, errors || 'server closed before the response');
    const response = JSON.parse(line.value);
    assert.equal(response.jsonrpc, '2.0');
    assert.equal(response.id, id);
    assert.ok(!response.error, JSON.stringify(response.error));
    return response.result;
  }
  const init = await request('initialize', {
    protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'co-opt-tests', version: '1' },
  });
  assert.equal(init.protocolVersion, '2025-11-25');
  send({ method: 'notifications/initialized' });
  const catalog = await request('tools/list', {});
  const ops = { surface:'coopt_surface', inspect: 'coopt_inspect_design', 'wavefront-rms': 'coopt_wavefront_rms', 'spot-rms':'coopt_spot_rms', mtf: 'coopt_mtf',
    calculate:'coopt_calculate',catalog:'coopt_catalog',analyze:'coopt_analyze',optimize:'coopt_optimize',workflow:'coopt_workflow' };
  assert.deepEqual(catalog.tools.map(tool => tool.name).sort(), Object.values(ops).sort());
  assert.ok(catalog.tools.every(tool => tool.annotations.readOnlyHint === true));
  const call = (op, args) => request('tools/call', { name: ops[op], arguments: args });
  // Real CLI and stdio entry points must agree for a saved LED design.
  await writeFile(spotTriplet,await readFile(path.join(cwd,'Examples/LED Collimator.json')));
  const illumination=JSON.parse(await readFile(path.join(cwd,'src/app/light/examples.json'),'utf8')).tapered;
  const lightConditions={op:'lightTrace',summaryOnly:true,coLight:illumination,emitter:{samples:2048},
    baffleScan:{positionsMm:[55,60],radiiMm:[5.6,5.64],maxDirectLossPp:0.1}};
  const inspectedLed=await call('inspect',{path:spotTriplet});
  assert.ok(!inspectedLed.isError);
  const lightReport=await call('surface',{path:spotTriplet,conditions:lightConditions});
  assert.ok(!lightReport.isError,lightReport.content[0].text.slice(0,180));
  const surfaceCli=['surface','--model',spotTriplet,'--conditions',JSON.stringify(lightConditions)];
  const illuminationCli=JSON.parse(cli(surfaceCli));
  assert.deepEqual(lightReport.structuredContent,illuminationCli);
  assert.ok(illuminationCli.result.cases[2].strayMw<illuminationCli.result.cases[1].strayMw);
  assert.equal(illuminationCli.result.baffleScan.rows.length,4);
  assert.match(cli([...surfaceCli,'--format','csv']),/strayMw/);
  await writeFile(spotTriplet,await readFile(path.join(cwd,'tests/fixtures/native-triplet.json')));
  const spots=[{configurationId:1,field:1,wavelengthNm:587.5618,pattern:'annular',ringCount:5,rayCount:256},
    {configurationId:1,field:8,wavelengthNm:587.5618,pattern:'grid',rayCount:256}];
  const spotReport=await call('spot-rms',{path:spotTriplet,conditions:spots});
  assert.ok(!spotReport.isError,spotReport.content[0].text.slice(0,180));
  assert.deepEqual(spotReport.structuredContent,JSON.parse(cli(['spot-rms','--model',spotTriplet,'--conditions',JSON.stringify(spots)])));
  for(const row of spotReport.structuredContent.results) {
    assert.ok(row.rms.value>0 && row.samples.valid>0);
    assert.equal(row.rms.unit,'µm');
  }
  const badGrid=await call('spot-rms',{path:spotTriplet,conditions:[{...spots[1],ringCount:1}]});
  assert.equal(badGrid.isError,true);
  const listed=await call('catalog',{});
  assert.ok(!listed.isError,listed.content[0].text.slice(0,250));
  assert.deepEqual(listed.structuredContent,JSON.parse(cli(['catalog'])));
  const schemaFor = name => catalog.tools.find(tool=>tool.name===name).inputSchema.properties.conditions;
  const calculators=listed.structuredContent.calculators;
  const analyses=listed.structuredContent.analyses.flatMap(group=>group.items.map(item=>item.value));
  assert.deepEqual(schemaFor(ops.calculate).properties.name.enum,calculators);
  assert.deepEqual(schemaFor(ops.analyze).properties.name.enum,analyses);
  assert.ok(calculators.length>=17 && analyses.length>=22);
  assert.equal(new Set(analyses).size,analyses.length);
  const lookup=await call('catalog',{conditions:{calculator:'psf'}});
  assert.ok(lookup.structuredContent.schema.properties.parameters.required.includes('gridOpd'));
  assert.deepEqual(lookup.structuredContent,JSON.parse(cli(['catalog','--conditions','{"calculator":"psf"}'])));
  const rejected=await call('calculate',{path:model,conditions:{name:'paraxial',parameters:{opticalSystemRows:[]}}});
  assert.equal(rejected.isError,true);
  assert.ok(JSON.stringify(catalog.tools).length<20000,'Keep MCP tool discovery compact');
  for(const [sample,conditions] of [
    ['Multilayer AR Lens',{op:'filmSpectrum',surfaceIndex:1,samples:[{angleDeg:30,wavelengthNm:550}]}],
    ['Dielectric Mirror 12 Layers',{op:'filmSpectrum',surfaceIndex:1,samples:[{wavelengthNm:450},{wavelengthNm:550}],angleMap:{anglesDeg:[0,30,70],engine:'cpu'}}],
    ['Multilayer AR Lens',{op:'filmDesign',surfaceIndex:1,iterations:3,samples:[{wavelengthNm:550,target:0}]}],
    ['Kinoform 8 Levels',{op:'physicalProfile',surfaceIndex:1,intervals:32}],
    ['Kinoform 8 Levels',{op:'diffractionOrders',surfaceIndex:1,xyMm:[.5,0]}],
    ['Pattern Projection',{op:'physicalTrace',summaryOnly:true,emitter:{samples:32}}],
    ['Pattern Projection',{op:'physicalTrace',validateOnly:true}],
  ]){
    const file=path.join(base,'physical.json');
    const content=await readFile(path.join(cwd,'Examples',sample+'.json'));
    await writeFile(file,content);
    try {
      const meta=await call('inspect',{path:file});
      assert.ok(!meta.isError,meta.content[0].text.slice(0,180));
      const mcp=await call('surface',{path:file,conditions});
      assert.ok(!mcp.isError,mcp.content[0].text.slice(0,240));
      const values=JSON.parse(cli(['surface','--model',file,'--conditions',JSON.stringify(conditions)]));
      assert.deepEqual(mcp.structuredContent,values);
      assert.deepEqual(await readFile(file),content);
      const csv=asCsv('surface',values);
      assert.ok(csv.includes('requestSha256'));
      if(conditions.angleMap){
        assert.ok(csv.includes('mapEngine'));
        assert.equal(csv.trim().split(/\r?\n/).length,7);
        assert.ok(Math.abs(values.result.angleMap.rs[1]-.9865873395196728)<2e-12);
      }
      assert.ok(values.conditions.requestSha256 && values.conditions.precision==='FP64');
    }finally{await unlink(file);}
  }
  const surfaceFixture=async name=>JSON.parse(await readFile(path.join(cwd,'tests/fixtures/surface-'+name+'.json'),'utf8'));
  const cases=transportCases(await surfaceFixture('e1'),(await surfaceFixture('v1')).groups.nurbs);
  let compared=0;
  for (const {name,request:{model:design,conditions}} of cases) {
    const v1=path.join(base,'surface-'+name+'.json');
    await writeFile(v1,JSON.stringify(design));
    try {
      const inspect=await call('inspect',{path:v1});
      assert.ok(!inspect.isError,inspect.content[0].text.slice(0,220));
      assert.deepEqual(inspect.structuredContent.configurations[0].wavelengthsNm,[550]);
      const mcp=await call('surface',{path:v1,conditions});
      assert.ok(!mcp.isError,mcp.content[0].text.slice(0,220));
      const values=JSON.parse(cli(['surface','--model',v1,'--conditions',JSON.stringify(conditions)]));
      assert.deepEqual(mcp.structuredContent,values);
      compared+=compareResults(mcp.structuredContent,values).compared;
      if (name==='E1'||name==='SQP') {
        const op=name==='E1'?'analyze':'optimize';
        const alias=name==='E1'?{name:'spot-diagram',surfaceV1:conditions}:{surfaceV1:conditions};
        const other=await call(op,{path:v1,conditions:alias});
        assert.ok(!other.isError,other.content[0].text.slice(0,200));
        assert.deepEqual(other.structuredContent,values);
        assert.deepEqual(JSON.parse(cli([op,'--model',v1,'--conditions',JSON.stringify(alias)])),values);
      }
      if (name==='E1') {
        assert.ok(Math.abs(values.result.spotRmsUm-554.1624906463)<1e-6);
        assert.equal(values.result.gradient.columns.length,2);
        const bad=await call('surface',{path:v1,conditions:{op:'traceWithJacobian',surfaces:[]}});
        assert.ok(bad.isError);
      }
    } finally {await unlink(v1);}
  }
  t.diagnostic('CLI and MCP surface v1: '+cases.length+' cases, '+compared+' numeric results');
  const scope=path.join(base,'telescope.json');
  await writeFile(scope,await readFile(path.join(cwd,'Examples','Afocal Telescope.json')));
  try {
    for(const [op,input] of [['inspect'],['wavefront-rms',[{field:2,wavelengthNm:550,gridSize:33}]],
      ['calculate',{name:'angular-mtf',parameters:{objectIndex:1,wavelengths:[.55],gridSize:32,frequenciesCyclesPerMrad:[0,1,10]}}]]){
      const response=await call(op,{path:scope,conditions:input});
      assert.ok(!response.isError, response.content[0].text.slice(0,250));
      const args=[op,'--model',scope];
      if(input)args.push('--conditions',JSON.stringify(input));
      const value=JSON.parse(cli(args));
      assert.deepEqual(value,response.structuredContent);
      if(op==='inspect')assert.equal(value.configurations[0].imageSpace,'afocal');
      if(op==='wavefront-rms')assert.equal(value.results[0].conditions.afocalPlane.location,'exit-pupil');
      if(op==='calculate')assert.ok(Math.abs(value.result.tangential[0]-1)<1e-10);
    }
  } finally {await unlink(scope);}
  t.diagnostic('Afocal telescope through CLI and MCP: inspect, field 2 raw wavefront, angular MTF');
  const denied = await call('inspect', { path: path.join(cwd, 'package.json') });
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /outside/);
  for (const [op, input] of [['inspect'], ['calculate',{name:'paraxial',configurationId:1}], ['wavefront-rms', conditions], ['mtf', inputs().conditions]]) {
    const response = await call(op, { path: model, conditions: input });
    assert.ok(!response.isError, response.content[0].text.slice(0, 240));
    const viaMcp = response.structuredContent;
    assert.deepEqual(JSON.parse(response.content[0].text), viaMcp);
    const args = [op, '--model', model];
    if (input) args.push('--conditions', JSON.stringify(input));
    const viaCli = JSON.parse(cli(args));
    assert.deepEqual(viaMcp, viaCli, op + ' must return identical results over both transports');
    if (op === 'inspect') {
      assert.equal(viaCli.documentSha256, reference.modelSha256);
      assert.equal(viaCli.configurations.length, 3);
    } else if (op === 'calculate') {
      assert.equal(viaCli.model.documentSha256, reference.modelSha256);
      assert.ok(Math.abs(viaCli.result.metrics.EFL-28.8712777619538)<1e-8);
      assert.match(cli([...args,'--format','csv']),/\/result\/metrics\/EFL,28\.871/);
    } else if (op === 'wavefront-rms') {
      assert.equal(viaCli.results.length, waveCases.length);
      viaCli.results.forEach((row, i) => {
        verifyWave(row.rms.value, row.samples.valid, waveCases[i]);
        assert.equal(row.rms.unit, 'waves');
        assert.equal(row.model.documentSha256, reference.modelSha256);
        assert.equal(row.conditions.field, conditions[i].field);
        assert.equal(row.conditions.imageSurface, 39);
        assert.equal(row.conditions.wavelengthNm, 550);
        assert.deepEqual(row.conditions.removedTerms, []);
      });
    } else {
      assert.equal(verifyMtf(viaCli).comparedValues, 96);
      const csv = cli([...args, '--format', 'csv']);
      assert.equal(csv.trim().split('\r\n').length, 49);
      assert.match(csv, /frequencyLpMm,sagittal,tangential/);
    }
  }
  const bad = await call('workflow',{path:model,conditions:{steps:[{op:'eval',text:'1+2'}]}});
  assert.equal(bad.isError,true);
  const blocked = await call('analyze',{path:path.join(cwd,'package.json'),conditions:{name:'psf'}});
  assert.equal(blocked.isError,true);
  assert.match(blocked.content[0].text,/outside/);
  const sampling={name:'psf',pupilGrid:32,pick:'/responses/0/result/metrics'};
  const response=await call('analyze',{path:model,conditions:sampling});
  assert.ok(!response.isError,response.content[0].text.slice(0,280));
  const report=response.structuredContent;
  assert.equal(report.model.documentSha256,reference.modelSha256);
  assert.equal(report.session.runtime,'offline-web');
  assert.ok(report.result.fwhm.average > 0);
  assert.equal(report.result.peakIntensity,1);
  const args=['analyze','--model',model,'--conditions',JSON.stringify(sampling)];
  const repeated=JSON.parse(cli(args));
  assert.ok(Math.abs(report.result.fwhm.average-repeated.result.fwhm.average)<1e-8);
  const run=await call('workflow',{path:model,conditions:{steps:[
    {op:'configure',id:'1'},{op:'calculate',conditions:{name:'paraxial'},pick:'/result/metrics/EFL'},
    {op:'command',text:'LIS'}]}});
  assert.ok(!run.isError,run.content[0].text.slice(0,200));
  assert.ok(Math.abs(run.structuredContent.results[1].data-28.8712777619538)<1e-8);
  const before=await call('inspect',{path:singlet});
  assert.equal(before.structuredContent.configurations[0].fieldCount,2);
  const opt={method:'kkt-sqp',grid:32,maxIterations:3,includeModel:true};
  const optimized=await call('optimize',{path:singlet,conditions:opt});
  assert.ok(!optimized.isError,optimized.content[0].text.slice(0,200));
  const updated=optimized.structuredContent.optimizedModel.configurations.configurations[0].opticalSubsystems[0];
  assert.ok(Math.abs(Number(updated.rows[1].radius)-50)>1e-4);
  const cliOpt=JSON.parse(cli(['optimize','--model',singlet,'--conditions',JSON.stringify(opt)]));
  assert.equal(cliOpt.optimizedModel.configurations.configurations[0].opticalSubsystems[0].rows[1].radius,updated.rows[1].radius);
  const search={method:'global-search',grid:16,maxIterations:2,rounds:2,searchSeed:18,searchSpan:12.5};
  const fits=await call('optimize',{path:singlet,conditions:search});
  assert.ok(!fits.isError,fits.content[0].text.slice(0,250));
  const selected=output=>output.result.responses.find(row=>row.command==='optimize').result;
  const slsqp={method:'slsqp',grid:32,maxIterations:12,includeModel:true,inequalityConstraints:true,autoDiff:false};
  const sl=await call('optimize',{path:singlet,conditions:slsqp});
  assert.ok(!sl.isError,sl.content[0].text.slice(0,250));
  const slResult=selected(sl.structuredContent);
  assert.equal(slResult.method,'slsqp');
  assert.equal(slResult.slsqp.engine,'rust-wasm');
  assert.equal(slResult.converged,true);
  const local=JSON.parse(cli(['optimize','--model',singlet,'--conditions',JSON.stringify(slsqp)]));
  assert.equal(selected(local).score,slResult.score);
  const slRows=doc=>doc.optimizedModel.configurations.configurations[0].opticalSubsystems[0].rows;
  assert.equal(slRows(local)[1].radius,slRows(sl.structuredContent)[1].radius);
  assert.ok(Math.abs(Number(slRows(local)[1].radius)-50)>1e-4);
  const {method,rounds,winningRound}=selected(fits.structuredContent);
  assert.equal(method,'global-search');
  assert.equal(rounds.length,2);
  assert.ok(rounds.some(r=>r.round===winningRound && Number.isFinite(r.score)));
  assert.equal(rounds[0].start.phase,'initial');
  assert.equal(rounds[1].start.seed,18);
  assert.equal(rounds[1].start.spanPercent,12.5);
  assert.equal(rounds[1].start.proposed,8);
  const repeatedSearch=selected(JSON.parse(cli(['optimize','--model',singlet,'--conditions',JSON.stringify(search)])));
  assert.equal(repeatedSearch.winningRound,winningRound);
  assert.deepEqual(repeatedSearch.rounds,rounds);
  assert.equal((await call('inspect',{path:singlet})).structuredContent.documentSha256,before.structuredContent.documentSha256);
  assert.deepEqual(inputs().model,JSON.parse(await readFile(model,'utf8')));
  const missing = await call('wavefront-rms', {path: model, conditions: [{...conditions[0], field: 999}]});
  assert.equal(missing.isError, true);
  assert.match(missing.content[0].text, /existing saved field/);
});
