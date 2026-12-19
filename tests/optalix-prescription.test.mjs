import test from 'node:test';
import assert from 'node:assert/strict';
import {parseZMXTextToOpticalSystemRows} from '../import-export/zemax-import.ts';
import {usesSurfaceSpot} from '../src/analysis/surface-spot.mjs';
import {getRefractiveIndex} from '../raytracing/core/ray-paraxial.ts';

// Synthetic input. The vendor's example library is not required.
const read=(glass,fields='FTYP 1\nFLDX 2 -3\nFLDY 0 20\nFWGT 100 100',object='1.0e20')=>
  parseZMXTextToOpticalSystemRows(`EPD 11
WL .65627 .58756 .48613
WTW 1 1 1
REF 1
${fields}
SUR 0
THI ${object}
SUR 1
CUY 0.04
GLA ${glass}
THI 4
SUR 2
STO
APE 1 4.25 4.25 0 0 0 1 0 0
THI 11
SUR 3
THI 0`);

test('OTX list fields are not indexed. Preserve the stop and the selected wavelength.',()=>{
  const r=read('5168.642');
  assert.deepEqual(r.objectRows.map(q=>[q.position,q.xHeightAngle,q.yHeightAngle]),[['Angle',2,0],['Angle',-3,20]]);
  assert.deepEqual(r.sourceRows.map(q=>q.wavelength),[.65627,.58756,.48613]);
  assert.equal(r.sourceRows[0].primary,'Primary Wavelength');
  assert.equal(r.rows[2].semidia,4.25);
  assert.equal(r.rows[2]['object type'],'Stop');
  assert.equal(r.entrancePupilDiameterMm,11);
  assert.equal(r.rows[0].thickness,'INF');
  const more=read('N-BK7','FTYP 1\nFLDY 3 -11\n 15 20','120');
  assert.deepEqual(more.objectRows.map(q=>[q.position,q.yHeightAngle]),[3,-11,15,20].map(y=>['Angle',y]));
  const real=read('N-BK7','FTYP 4\nFLDX 0 0\nFLDY 0 9');
  assert.equal(real.objectRows[1].position,'ImageHeight');
  assert.deepEqual(real.objectRows[1].__cooptImageHeightTarget,{x:0,y:9});
});

test('explicit OTX stop aiming survives serialization. Other angular fields retain their evaluator.',()=>{
  for (const mode of ['STO','2','ENP','1']) {
    const q=read('514.642','RAIM '+mode+'\nFTYP 1\nFLDY 0 12');
    const rows=JSON.parse(JSON.stringify(q.rows));
    rows[1].semidia=12;
    assert.equal(usesSurfaceSpot(rows,q.objectRows),['STO','2'].includes(mode));
    rows[0].thickness=300;
    assert.equal(usesSurfaceSpot(rows,q.objectRows),false);
  }
});

test('OTX fictitious glass uses nd and Vd. Keep explicit indices and catalogue names intact.',()=>{
  for (const [code,nd,vd] of [['5168.642',1.5168,64.2],['6130.593',1.613,59.3],['514.642',1.514,64.2],
    ['514642',1.514,64.2],['2.1123:18.0',2.1123,18],['627.363',1.627,36.3]]) {
    const {rows}=read(code);
    const q=rows[1],n=l=>getRefractiveIndex(q,l);
    assert.equal(Number(q.material),nd);
    assert.equal(Number(q.abbe),vd);
    assert.ok(Math.abs(n(.5875618)-nd)<5e-6);
    assert.ok(Math.abs((nd-1)/(n(.4861327)-n(.6562725))-vd)<.03);
  }
  for(const v of ['N-BK7','1.55','E-SF11'])assert.equal(read(v).rows[1].material,v);
});
