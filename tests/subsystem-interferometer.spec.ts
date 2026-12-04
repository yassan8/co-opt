import { expect, test } from '@playwright/test';
import { compileSubsystemInterferometer } from '../analysis/subsystem-interferometer';
import { createRowSubsystem, editPrescriptionSurface, lensSurface, prescriptionValue, type RouteSubsystem } from '../data/optical-subsystems';
import type { Configuration } from '../data/table-configuration';
import { resolveOptalixLayout } from '../import-export/optalix-interferometer';
import { subsystemOrigins } from '../data/subsystem-geometry';
import { buildInterferometerTrace } from '../analysis/interferometer-prescription-trace';

test('saved coordinate breaks apply offset and tilt in both transform orders', () => {
  for (const order of [0,1]) {
    const rows = JSON.parse(JSON.stringify([
      {...lensSurface(0,'Object'),thickness:5},
      {...lensSurface(1),surfType:'Coord Break',decenterX:2,tiltY:30,order,thickness:10},
      lensSurface(2,'Image'),
    ]));
    const [,coordinateBreak,image] = subsystemOrigins(rows);
    expect(coordinateBreak.origin.x).toBeCloseTo(order===0?2:Math.sqrt(3));
    expect(Math.abs(image.origin.x-coordinateBreak.origin.x)).toBeCloseTo(5);
    expect(image.origin.z-coordinateBreak.origin.z).toBeCloseTo(5*Math.sqrt(3));
  }
});

test('OpTaliX editable tilt preserves the imported value and supports automatic references', () => {
  const group = {id:'route',name:'Imported',source:'route',visible:true,setting:1,first:1,last:2} as RouteSubsystem;
  const a = {id:1,label:'Input',prescription:['SREF 1 10'],overrides:[]};
  const b = {id:2,label:'Mirror',prescription:['SREF 1 5','TILT 0 0 0 0 -45 0','SUT SDM'],overrides:[]};
  const route = {setting:1,surfaces:[a,b]};
  const config = {opticalSubsystems:[group],interferometerPrescription:{design:{detectorSurface:2,routes:[route]}}} as Configuration;
  expect(prescriptionValue(b,'BDE')).toBe('-45');
  expect(resolveOptalixLayout(route)[1].position.z).toBe(5);
  editPrescriptionSurface(config,group,2,'SREF','AUTO');
  editPrescriptionSurface(config,group,2,'BDE','-30');
  const saved = JSON.parse(JSON.stringify(route)) as typeof route;
  expect(prescriptionValue(saved.surfaces[1],'BDE')).toBe('-30');
  expect(resolveOptalixLayout(saved)[1].position.z).toBe(15);
  expect(resolveOptalixLayout(saved)[1].normal.x).toBeCloseTo(0.5);
  editPrescriptionSurface(config,group,2,'ASPHERE_MODE','even');
  editPrescriptionSurface(config,group,2,'ASPHERE_K','-1');
  editPrescriptionSurface(config,group,2,'ASPHERE_COEF_0','0.0001');
  const asphericRoute = JSON.parse(JSON.stringify(route)) as typeof route;
  expect(resolveOptalixLayout(asphericRoute)[1].asphere).toMatchObject({mode:'even',conic:-1});
  expect(prescriptionValue(asphericRoute.surfaces[1],'ASPHERE_COEF_0')).toBe('0.0001');
  expect(()=>buildInterferometerTrace(asphericRoute,550)).toThrow(/S2.*aspheric/);
});

test('connected lens tables own both optical paths and their shared splitter interactions', () => {
  const section = (name: string, z: number, gap: number) => {
    const rows = [lensSurface(0), lensSurface(1)];
    rows[0].thickness = gap;
    const group = createRowSubsystem(name, rows);
    group.positionMm[2] = z;
    return group;
  };
  const entrance = section('Input', 0, 10);
  const measurement = section('Measurement', 10, 30);
  const reference = section('Reference', 10, 30);
  const imaging = section('Detector', 40, 12);
  const connect = (from: typeof entrance, to: typeof entrance, interaction: 'reflect'|'transmit') =>
    ({from:from.id,to:to.id,align:false,sharedSurface:true,interaction});
  const model = {
    opticalSubsystems:[imaging,reference,entrance,measurement],
    subsystemRouting:'explicit',
    subsystemConnections:[connect(entrance,measurement,'transmit'),connect(entrance,reference,'reflect'),
      connect(measurement,imaging,'reflect'),connect(reference,imaging,'transmit')],
  } as Configuration;
  const paths = () => compileSubsystemInterferometer(model).routes.map(resolveOptalixLayout);
  const initial = paths();
  expect(initial.map(p=>p.map(s=>s.position.z))).toEqual([[0,10,40,52],[0,10,40,52]]);
  expect(initial.map(p=>p.map(s=>s.fields.get('SUT')?.[0]))).toEqual([['SD','SD','SDM','SD'],['SD','SDM','SD','SD']]);
  measurement.rows[0].radius = 80;
  expect(Number(paths()[0][1].fields.get('CUY')?.[0])).toBe(1/80);
  expect(Number(paths()[1][1].fields.get('CUY')?.[0])).toBe(0);
  imaging.positionMm[2] = 41;
  expect(paths).toThrow(/coincident/);
  imaging.positionMm[2] = 40;
  model.subsystemConnections!.pop();
  expect(paths).toThrow(/camera/);
});
