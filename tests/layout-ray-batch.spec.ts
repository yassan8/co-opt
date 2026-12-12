import { test, expect } from '@playwright/test';
import { Scene, LineSegments, LineBasicMaterial } from 'three';
import { LayoutRayBatch } from '../optical/layout-ray-batch';

import {layoutEntrancePlanes} from '../optical/layout-entrance-plane';

test('layout starts lie in the chief-normal plane per field without changing any trace',()=>{
  const ray=(objectIndex:number,type:string,dx:number,dy:number,x:number,y:number,z=0)=>({
    objectIndex,type,rayPath:[{x:x-2*dx,y:y-2*dy,z:z-2},{x,y,z},{x:0,y:0,z:10}]
  });
  const rays=[ray(0,'upper_marginal',0,0,0,1),ray(1,'upper_marginal',.2,-.3,1,2),
    ray(1,'chief',.2,-.3,0,0),ray(0,'chief',0,0,0,0),ray(1,'lower_marginal',.2,-.3,-1,-2,.5)];
  const original=structuredClone(rays);
  const project=layoutEntrancePlanes(rays,-20);
  for(const r of rays) {
    const path=project(r,r.rayPath);
    const {x,y,z}=path[0];
    if (r.objectIndex===0) expect(z).toBeCloseTo(-20,10);
    else {
      expect((x+4)*.2-(y-6)*.3+(z+20)).toBeCloseTo(0,10);
      expect((path[1].x-x)/(path[1].z-z)).toBeCloseTo(.2,12);
      expect((path[1].y-y)/(path[1].z-z)).toBeCloseTo(-.3,12);
    }
    expect(path[1]).toBe(r.rayPath[1]);
    expect(path[2]).toBe(r.rayPath[2]);
    expect(layoutEntrancePlanes(rays,null)(r,r.rayPath)).toBe(r.rayPath);
  }
  expect(rays).toEqual(original);
});

const path = (x: number) => [0, 2, 4].map(z => ({ x, y: z + 1, z }));

test('optical ray batches keep individual paths, ordered colours and section coordinates', () => {
  const scene = new Scene();
  const batch = new LayoutRayBatch(scene, 'XZ');
  const first = path(0);
  batch.add('cross-horizontal-obj0', 0, first);
  batch.add('cross-horizontal-obj0', 1, path(1).slice(0, 2));
  batch.add('chief-obj1', 2, path(2));
  batch.add('cross-horizontal-obj0', 3, path(3));
  batch.flush();
  expect(scene.children).toHaveLength(3);
  const lines = scene.children as LineSegments[];
  expect(lines.map(line => (line.material as LineBasicMaterial).color.getHex())).toEqual([0x225adc, 0xdd3b3b, 0x225adc]);
  const { geometry, userData } = lines[0];
  expect(Array.from(geometry.index!.array)).toEqual([0, 1, 1, 2, 3, 4]);
  expect(userData.raySpans).toEqual([
    { start: 0, count: 3, objectId: 'cross-horizontal-obj0-ray0', rayNumber: 0 },
    { start: 3, count: 2, objectId: 'cross-horizontal-obj0-ray1', rayNumber: 1 },
  ]);
  expect(Array.from(geometry.getAttribute('position').array)).toEqual([0,0,0, 0,0,2, 0,0,4, 1,0,0, 1,0,2]);
  expect(first).toEqual(path(0));
});

test('an optical batch can cross the 16-bit index boundary without wrapping', () => {
  const scene = new Scene();
  const batch = new LayoutRayBatch(scene, 'YZ');
  for (let i = 0; i < 22000; i++) batch.add('cross-vertical-obj1', i, path(i));
  batch.flush();
  expect(scene.children).toHaveLength(1);
  const geometry = (scene.children[0] as LineSegments).geometry;
  expect(geometry.index!.array).toBeInstanceOf(Uint32Array);
  expect(geometry.index!.count).toBe(88000);
  expect(geometry.index!.getX(87999)).toBe(65999);
  expect(geometry.getAttribute('position').getX(65999)).toBe(0);
});
