import test from 'node:test';
import assert from 'node:assert/strict';
import {auditPrescriptionDigits,auditDigitGroup,prescriptionDigitGroups,digitValue} from '../data/digit-audit.ts';

const gap=n=>digitValue(n,'thickness');
const radius=n=>digitValue(n,'radius');
const object={'object type':'Object',thickness:'INF'},image={'object type':'Image'};
const front={radius:'15.3',thickness:2.8,material:'N-BK7'};
const back={radius:-40.6,thickness:7.9,material:'AIR'};
const stop={'object type':'Stop',radius:'INF',thickness:6.12345789,material:'AIR'};
const spacer={radius:0,thickness:'3.14259876',material:'AIR'};
const rows=[object,front,back,stop,front,back,spacer,image];

test('canonical decimals keep the leading, embedded, and integer zeros',()=>{
  for (const [n,d] of [[0.5,'05'],['-.5','05'],['2.40','24'],['-02.40','24'],[0,'0'],[10,'10'],[105,'105'],[1.05,'105'],
      [10.20,'102'],['1000.000','1000'],['+1.20e-2','0012'],['5e2','500'],['.1e1','1'],[-0,'0'],['+00.0','0']]) {
    assert.equal(gap(n).digits,d);
  }
  for(const n of ['-INF','∞','INFINITY',Infinity,0,-0])assert.equal(radius(n).digits,'0');
  for(const n of [null,undefined,'','  ','NaN','INF',Infinity,'1 millimeter',false,'3,21','0x10','1e999999']){
    assert.ok(gap(n).invalid);
  }
  assert.ok(radius('').invalid);
});
test('tiny representation errors are visible, optional and bounded rather than rounded to a digit budget',()=>{
  for(const [n,d] of [['2.3000001','23'],['2.2999999','23'],['10.0000001','10'],[0.1+0.2,'03'],['1.9999999999999998','2']]){
    assert.equal(digitValue(n,'thickness',true).digits,d);
    assert.equal(digitValue(n,'thickness',true).adjusted,true);
    assert.notEqual(gap(n).digits,d);
  }
  for(const n of ['0.0000001','2.299999','2.3000002','1.23456789','1.23456781','1.0000001001','1.0000101','1.234567899123456789']){
    assert.equal(digitValue(n,'thickness',true).text,n);assert.equal(digitValue(n,'thickness',true).adjusted,false);
  }
  const near=[object,{...front,radius:15.3000001},back,image];
  assert.equal(auditPrescriptionDigits(near,undefined,true).adjusted,1);
  assert.equal(auditPrescriptionDigits(near,undefined,true).pass,true);
  assert.equal(auditPrescriptionDigits(near).pass,false);
  assert.equal(auditPrescriptionDigits([object,{...front,radius:15.300001},back,image]).pass,false);
});
test('independent groups, planar stop, following gap and optional last dummy',()=>{
  const frozen=structuredClone(rows);
  const r=auditPrescriptionDigits(rows);
  assert.equal(r.pass,true);
  assert.deepEqual(r.results.map(g=>g.kind),['lens','stop','lens','dummy']);
  assert.deepEqual(r.results.map(g=>g.digits),['1534062879','0612345789','1534062879','0314259876']);
  assert.equal(auditPrescriptionDigits([object,front,back,stop,front,back,image]).passed,3);
  assert.deepEqual(rows,frozen);
  assert.equal(auditPrescriptionDigits([object,image]).pass,false);
});
test('missing, repeated, conflicting and invalid values never produce a pass',()=>{
  const bad=[object,front,{...back,thickness:7.7},stop,front,back,spacer,image];
  const {results,pass,passed}=auditPrescriptionDigits(bad);
  assert.equal(pass,false);assert.equal(passed,3);
  assert.equal(results[0].duplicates,'7');assert.equal(results[0].missing,'9');
  assert.equal(results[1].pass,true);
  for(const row of [{...spacer,radius:1,thickness:20.3456789},{...spacer,thickness:0.123456789},
      {...spacer,thickness:'1.234567891'},{...spacer,radius:undefined}]) {
    assert.equal(auditPrescriptionDigits([object,row,image]).pass,false);
  }
  assert.equal(auditPrescriptionDigits([object,front,image]).pass,false);
  assert.equal(auditPrescriptionDigits([object,front,{...back,thickness:undefined},image]).pass,false);
  assert.equal(auditPrescriptionDigits([object,front,{...back,shape:{}},image]).pass,false);
});
test('manual groups reference individual live cells and ignore unrelated rows',()=>{
  const ref={kind:'selection',refs:[{row:3,field:'radius'},{row:6,field:'thickness'}]};
  assert.equal(auditDigitGroup(rows,ref).pass,true);
  assert.equal(auditDigitGroup(rows,{...ref,refs:ref.refs.concat(ref.refs[0])}).invalid,true);
  assert.equal(auditDigitGroup(rows,{...ref,refs:[]}).pass,false);
  const modified=structuredClone(rows);modified[6].thickness='3.14259872';
  assert.equal(auditDigitGroup(modified,ref).duplicates,'2');
  const flat=prescriptionDigitGroups(rows).flatMap(group=>group.refs.map(r=>r.row+r.field));
  assert.equal(new Set(flat).size,12);assert.equal(flat.length,12);
});