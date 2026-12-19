import test from 'node:test';
import assert from 'node:assert/strict';
import '../tools/local/model.mjs';
import { preloadRustRayTracingWasm } from '../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts';
import { traceClearRadii } from '../raytracing/core/auto-aperture.ts';
import { canAutoRadius, resolvePickups } from '../data/lens-cell-controls.ts';
import { resolveAutoRadii, stageAutoRadii } from '../data/auto-aperture.ts';

await preloadRustRayTracingWasm();
const field=(position,yHeightAngle,xHeightAngle=0)=>({id:1,enabled:true,position,xHeightAngle,yHeightAngle});
function planeSystem(){
  const rows=['Object','','Stop','','Image'].map((kind,i)=>({
    id:i, configurationSurfaceId:'ap'+i,'object type':kind,surfType:'Spherical',radius:'INF',conic:0,
    thickness:['INF',10,7,8,0][i],semidia:[60,0.1,4,0.1,90][i],material:'AIR',apertureShape:'Circular',
  }));
  for(const i of [1,3]) rows[i].lensCellControls={semidia:{mode:'A'}};
  const group={id:'sequential',source:'rows',rows};
  return {rows,group,config:{object:[field('Angle',0)],source:[{wavelength:.55}],opticalSubsystems:[group]}};
}
const radii=rows=>rows.map(r=>r.semidia);

test('stop-height envelope agrees with straight ray solutions for angle, image height and finite object',()=>{
  const {rows}=planeSystem();
  const check=(f,r1,r3)=>{
    const before=structuredClone(rows);
    const report=traceClearRadii(rows,[f],[.55],[1,3]);
    assert.deepEqual(rows,before);
    assert.ok(report.maxChiefErrorMm<1e-7);
    assert.ok(report.maxStopHeightMm<=4+1e-7);
    for(const [i,r] of [[1,r1],[3,r3]]) {
      assert.ok(report.radiiMm[i]>=r-1e-8);
      assert.ok(report.radiiMm[i]<r+.001);
    }
  };
  check(field('Angle',0),4,4);
  const slope=Math.tan(Math.PI/18);
  check(field('Angle',-10),4+10*slope,4+7*slope);
  check(field('Angle',0,10),4+10*slope,4+7*slope);
  check(field('ImageHeight',10),4+10*10/15,4+7*10/15);
  rows[0].thickness=100;
  check(field('ObjectHeight',10),(4*100+10*10)/110,(4*117+7*10)/110);
});

test('A ignores stale radii, respects manual clipping and rolls back rejected candidates',()=>{
  const {config,rows}=planeSystem();
  config.object.push({...field('Angle',45),id:2,enabled:false});
  config.source.push({enabled:false,wavelength:0});
  assert.equal(resolveAutoRadii(config,true),true);
  assert.deepEqual(radii(rows),[60,4,4,4,90]);
  assert.equal(resolveAutoRadii(config,true),false);
  rows[1].semidia=500;rows[3].semidia=.01;
  resolveAutoRadii(config,true);
  assert.deepEqual(radii(rows),[60,4,4,4,90]);
  rows[2].semidia=5;
  const staged=stageAutoRadii([config]);
  assert.deepEqual(radii(rows),[60,5,5,5,90]);
  staged.rollback();
  assert.deepEqual(radii(rows),[60,4,5,4,90]);
  delete rows[1].lensCellControls;
  rows[1].semidia=2.5;
  resolveAutoRadii(config,true);
  assert.deepEqual(radii(rows),[60,2.5,5,2.5,90]);
});

test('an invalid stop or a missing chief cannot publish a partial result',()=>{
  const {config,group,rows}=planeSystem();
  assert.deepEqual(rows.map(row=>canAutoRadius(group,row,'semidia')),[false,true,false,true,false]);
  resolveAutoRadii(config,true);
  delete rows[3].lensCellControls;
  rows[3].semidia=1;
  config.object.push({...field('Angle',30),id:2});
  const before=radii(rows);
  assert.throws(()=>resolveAutoRadii(config,true),/主光線/);
  assert.deepEqual(radii(rows),before);
  assert.ok(resolveAutoRadii(config));
  assert.match(rows[1].lensCellControls.semidia.issue,/主光線/);
  config.object.pop();
  resolveAutoRadii(config,true);
  assert.equal(rows[1].semidia,1);
  assert.equal(rows[1].lensCellControls.semidia.issue,undefined);
  rows[3].lensCellControls={semidia:{mode:'S',sourceId:'ap1',scale:1,offset:0}};
  assert.throws(()=>resolvePickups(config),/循環/);
  delete rows[3].lensCellControls;
  rows[2].semidia=0;
  assert.throws(()=>resolveAutoRadii(config,true),/ストップ/);
});
