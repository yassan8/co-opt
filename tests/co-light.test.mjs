import {test} from 'node:test';
import {readSnapshot,readHousing,ticket,isTicket} from '../src/app/light/exchange.ts';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runSavedAnalysis} from '../src/analysis/saved-design.mjs';
import {surfaceRows} from '../src/analysis/surface-csv.mjs';
import {example,readDocument,startingGrid,scanSettings,copyWithHousing} from '../src/app/light/model.ts';
const model=JSON.parse(readFileSync(new URL('../Examples/LED Collimator.json',import.meta.url),'utf8').replace(/^\uFEFF/,''));
const settings=example('tapered');
test('co-light exchange isolates sessions and permits only complete mechanism values',()=>{
  const tickets=Array.from({length:25},ticket);
  assert.equal(new Set(tickets).size,tickets.length);
  assert.ok(tickets.every(isTicket));
  assert.equal(isTicket(''),false);
  assert.equal(isTicket(tickets[0]+'/other'),false);
  const v=readHousing(settings);
  v.barrel.startMm=7;
  assert.equal(settings.barrel.startMm,2);
  for(const invalid of [
    {...settings,emitter:{powerMw:3}}, {...settings,version:2},
    {...settings,barrel:{...settings.barrel,profile:123}}, {...settings,seed:2**32},
    {...settings,barrel:{...settings.barrel,reflectance:Infinity}},
    {...settings,baffles:Array(17).fill(settings.baffles[0])},
    {...settings,baffles:[{...settings.baffles[0],zMm:'60'}]}, {...settings,baffles:[null]},
    {...settings,maxInteractions:0}, {...settings,minRelativePower:1}
  ])assert.throws(()=>readHousing(invalid));
  const d={kind:'co-light.study',version:1,label:'test',configurationId:'1',request:{
    op:'lightTrace',version:1,coLight:settings,surfaces:[],spectrum:[{wavelengthNm:588,weight:1}]}};
  assert.equal(readSnapshot(d),d);
  for(const patch of [{op:'optimize'},{version:2},{validateOnly:true},{summaryOnly:true},
    {baffleScan:{}},{spectrum:[]},{spectrum:[{wavelengthNm:0,weight:1}]}]){
    assert.throws(()=>readSnapshot({...d,request:{...d.request,...patch}}));
  }
});
const call=(conditions,design=model)=>runSavedAnalysis({model:design,op:'surface',conditions});
const light=async(coLight=settings,other={},design=model)=>(await call({op:'lightTrace',coLight,...other},design)).result;
const near=(x,y,eps=1e-10)=>assert.ok(Number.isFinite(x)&&Math.abs(x-y)<=eps,x+' != '+y+' ± '+eps);
function audit(c){
  const power=['upstreamLossMw','entranceBlockedMw','wallAbsorbedMw','baffleAbsorbedMw','outsideSensorMw','returnedMw','truncatedMw','directMw','strayMw'];
  for(const q of [c,...c.spectrum]){
    for(const name of power)assert.ok(q[name]>=-1e-10,name);
    near(q.inputMw,power.reduce((s,key)=>s+q[key],0),1e-9);
    near(q.balanceErrorMw,0,1e-9);
    near(q.strayMw+q.directMw,q.receivedMw);
    near(q.efficiency,q.receivedMw/q.inputMw);
  }
  near(c.sensor.receivedMw,c.receivedMw);
  for(const key of power)near(c[key],c.spectrum.reduce((s,line)=>s+line[key],0));
  if(!c.maps)return;
  const s=c.sensor;
  for(const [channel,key] of [['total','receivedMw'],['direct','directMw'],['stray','strayMw']]){
    const map=c.maps[channel];
    assert.equal(map.length,s.binsX*s.binsY);
    near(map.reduce((a,b)=>a+b,0)*s.widthMm*s.heightMm/map.length/1000,c[key]);
  }
  assert.ok(c.paths.length<=96);
}
test('co-light · compare one physical bundle, integrate maps, keep old designs and detector results unchanged',async()=>{
  const saved=copyWithHousing(model,1,settings);
  assert.equal(readDocument(model).source.config.physicalOptics.coLight,undefined);
  assert.deepEqual(readDocument(saved).source.config.physicalOptics.coLight,settings);
  const base=(await call({op:'physicalTrace'},model)).result;
  const old=(await call({op:'physicalTrace'},saved)).result;
  assert.deepEqual(old,base);
  const answer=await call({op:'lightTrace'},saved);
  const r=answer.result;
  assert.deepEqual(r.cases.map(c=>c.id),['open','barrel','baffled']);
  assert.equal(r.launched,98304);
  assert.equal(r.sensorZMm,70);
  const [o,b,a]=r.cases;
  near(o.receivedMw,1.9654355881772116,1e-9);
  near(o.efficiency,base.efficiency);
  near(o.sensor.uniformity,base.sensor.uniformity);
  assert.deepEqual(o.maps.total,base.sensor.maps.irradiance);
  assert.equal(o.strayCount,0);
  near(b.strayMw,0.002334992033265743,1e-10);
  near(a.strayMw,0.0008284052128365937,1e-10);
  assert.ok(a.directMw<b.directMw && b.directMw<o.directMw);
  assert.equal(b.wallHits,2344);
  assert.equal(a.baffleHits,1520);
  assert.ok(a.paths.some(p=>p.kind==='stray'&&p.wallHits));
  assert.ok(o.paths.some(p=>p.index>16384));
  for(const c of r.cases)audit(c);
  const rows=Array.from(surfaceRows(answer));
  assert.deepEqual(rows.map(q=>q.scenario),['open','barrel','baffled']);
  near(rows[2].strayFraction,a.strayFraction);
  const straight=await light(example('straight'),{summaryOnly:true});
  assert.equal(straight.cases[1].wallHits,0);
  near(straight.cases[1].efficiency,o.efficiency);
  near(straight.cases[2].efficiency,0.9668861329135415);
  assert.equal(straight.cases[2].strayMw,0);
  assert.ok(!straight.cases[1].maps&&!straight.cases[1].paths);
});

test('co-light · independent three-wavelength check by moving the original detector to two z planes',async()=>{
  // No housing solver here. Reconstruct each incident line from two ordinary
  // sequential detector intercepts. Locate the single collision by bisection.
  const coLight=example('tapered'),n=2048;
  // Blue clears the ordinary wall. Include a tighter cylinder exit as
  // a second prescription-independent check with hits at all wavelengths.
  for(const exitRadius of [5.5,5.2])for(const wavelengthNm of [450,550,650]){
    coLight.barrel.exitRadiusMm=exitRadius;
    coLight.baffles[0].radiusMm=exitRadius+0.14;
    const args={wavelengthNm,emitter:{samples:n}};
    const at=async z=>(await call({op:'physicalTrace',...args,sensor:{defocusMm:z-70}})).result.raySamples;
    const entrance=await at(2),exit=await at(65);
    assert.equal(entrance.length,n);
    const r=await light(coLight,args);
    const [,tube,plate]=r.cases;
    const slope=(exitRadius-8.5)/63;
    let hit=0,masked=0;
    const bins=[tube,plate].map(()=>new Float64Array(32*32));
    for(let i=0;i<n;i++){
      const a=entrance[i].xy,b=exit[i].xy,v=a.map((x,k)=>(b[k]-x)/63);
      const p=z=>a.map((x,k)=>x+(z-2)*v[k]);
      const outside=z=>Math.hypot(...p(z))>8.5+(z-2)*slope;
      let receiver=p(70),atBaffle=p(60),fraction=1;
      if(outside(65)){
        hit++;
        let lo=2,hi=65;
        for(let it=0;it<55;it++){
          const z=(lo+hi)/2;
          if(outside(z))hi=z;else lo=z;
        }
        const q=p(hi),radius=Math.hypot(...q);
        // Resolve the incident vector along the cone generator and the
        // azimuthal tangent. A mirror reverses only its normal projection.
        const [x,y]=q.map(c=>c/radius);
        const g=(1+slope*(x*v[0]+y*v[1]))/(1+slope*slope),u=x*v[1]-y*v[0];
        const out=[2*(slope*g*x-u*y)-v[0],2*(slope*g*y+u*x)-v[1]];
        const reflected=z=>q.map((x,k)=>x+(z-hi)*out[k]/(2*g-1));
        receiver=reflected(70);
        if(hi<60)atBaffle=reflected(60);
        fraction=0.05;
      }
      const col=Math.floor((receiver[0]+8)*2),row=Math.floor((8-receiver[1])*2);
      assert.ok(col>=0&&row>=0&&col<32&&row<32);
      const w=entrance[i].stokes[0]*2/n*fraction;
      bins[0][row*32+col]+=w;
      if(Math.hypot(...atBaffle)>=coLight.baffles[0].radiusMm)masked++;
      else bins[1][row*32+col]+=w;
    }
    if(wavelengthNm===450&&exitRadius===5.5)assert.deepEqual([hit,masked],[0,0]);
    else assert.ok(hit>0&&masked>0);
    assert.equal(tube.wallHits,hit);
    assert.equal(plate.baffleHits,masked);
    [tube,plate].forEach((c,i)=>c.maps.total.forEach((x,k)=>near(x,bins[i][k]*4000,1e-8)));
  }
});

test('co-light · black-plate scan matches separate full traces and ignores the existing plate',async()=>{
  const coLight=example('tapered');
  const baffleScan=scanSettings(startingGrid(coLight));
  const {baffleScan:s}=await light(coLight,{baffleScan,summaryOnly:true});
  assert.equal(s.rows.length+s.skipped,9*41);
  assert.equal(s.rows.length,261);
  const row=s.rows[s.bestIndex];
  assert.deepEqual([row.zMm,row.radiusMm],[60,5.64]);
  const small={positionsMm:[55,59,62],radiiMm:[5.42,5.6,5.7],maxDirectLossPp:0.5};
  const args={summaryOnly:true,emitter:{samples:2048}};
  coLight.baffles=[];
  coLight.barrel.diffuseFraction=.4;
  const q=await light(coLight,{...args,baffleScan:small});
  assert.equal(q.cases.length,2);
  for(const trial of q.baffleScan.rows){
    const plate={zMm:trial.zMm,radiusMm:trial.radiusMm};
    const actual=(await light({...coLight,baffles:[plate]},args)).cases[2];
    near(trial.strayMw,actual.strayMw);
    near(trial.directMw,actual.directMw);
    near(trial.efficiency,actual.efficiency);
  }
});
test('co-light · LED distribution, coating, scattered paths and finite power accounting',async()=>{
  const coLight=example('tapered'),params={wavelengthNm:550,emitter:{samples:8192}};
  const a=await light(coLight,params);
  const b=await light(coLight,{...params,emitter:{...params.emitter,angular:'tabulated',
    intensityTable:[[0,1],[17,Math.cos(17*Math.PI/180)]]}});
  for(const i of [0,1,2]){
    near(a.cases[i].receivedMw,b.cases[i].receivedMw);
    assert.equal(a.cases[i].strayCount,b.cases[i].strayCount);
  }
  const clear=structuredClone(model);
  for(const row of clear.configurations.configurations[0].opticalSubsystems[0].rows)delete row.physical;
  const bare=await light(coLight,params,clear);
  assert.ok(Math.abs(bare.cases[0].receivedMw-a.cases[0].receivedMw)>0.001);
  // Narrow the wall so that the test exercises multiple encounters,
  // including returns to the lens and the interaction limit.
  coLight.barrel.exitRadiusMm=4.8;
  coLight.baffles=[{zMm:60,radiusMm:4.74,reflectance:.8,diffuseFraction:.4},{zMm:50,radiusMm:4,reflectance:.2}];
  coLight.barrel.diffuseFraction=1;
  coLight.barrel.reflectance=.9;
  coLight.maxInteractions=2;
  const c=await light(coLight,params);
  for(const row of c.cases)audit(row);
  assert.ok(c.cases[2].returnedMw>0&&c.cases[2].truncatedMw>0);
  assert.ok(c.cases[1].scatteredStrayMw>0);
  coLight.baffles.reverse();
  assert.deepEqual((await light(coLight,params)).cases,c.cases);
  coLight.baffles=[{zMm:3,radiusMm:0}];
  const masked=(await light(coLight,params)).cases[2];
  audit(masked);
  assert.equal(masked.strayFraction,null);
  assert.equal(masked.efficiency,0);
});
test('co-light · fail closed on missing/invalid settings and unsupported mixing',async()=>{
  await assert.rejects(call({op:'lightTrace'}),/coLight/);
  await assert.rejects(light(settings,{waveMap:{}}),/physicalTrace/);
  await assert.rejects(call({op:'physicalTrace',coLight:settings}),/lightTrace/);
  for(const coLight of [
    {...settings,barrel:{...settings.barrel,endMm:72}},
    {...settings,baffles:[{zMm:10,radiusMm:2},{zMm:10,radiusMm:1}]},
    {...settings,baffles:[{zMm:60,radiusMm:7}]},
    {...settings,barrel:{...settings.barrel,reflectance:1.1}}
  ])await assert.rejects(light(coLight,{validateOnly:true}));
  await assert.rejects(light(settings,{emitter:{angular:'tabulated',intensityTable:[[0,1],[10,-2]]}}));
  assert.equal((await light(settings,{validateOnly:true})).validated,true);
});
