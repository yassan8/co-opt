import {expect, type Frame} from '@playwright/test';

export function readRays(frame: Frame, axis = '3D') {
  return frame.evaluate(axis => {
    const w = window as any;
    const scene = w.scene ?? w.getScene?.();
    const camera = w.camera ?? w.getCamera?.();
    if (!scene || !camera || (scene.userData.renderSectionAxis || '3D') !== axis) return [];
    const lines: {field:number, chief:boolean, rim:boolean, pts:number[][]}[] = [];
    scene.traverseVisible(line => {
      if (!line.userData.isRayLine || !line.layers.test(camera.layers)) return;
      const attr = line.geometry.getAttribute('position');
      for (const span of line.userData.raySpans ?? [{start:0, count:attr.count, objectId:line.userData.objectId}]) {
        const id = String(span.objectId);
        const pts: number[][] = [];
        for (let i = span.start; i < span.start + span.count; i++) {
          const p = line.localToWorld(new w.THREE.Vector3().fromBufferAttribute(attr, i)).toArray();
          if (!pts.length || pts.at(-1)!.some((v,j) => p[j] !== v)) pts.push(p);
        }
        lines.push({field: Number(id.match(/-obj(\d+)/)?.[1]), chief: id.startsWith('chief-'), rim: id.startsWith('rim-reference-'), pts});
      }
    });
    return lines;
  }, axis);
}

// A visible section must already have the same scale, centre and orientation
// as Fit all, even if an assembly or comparison layer arrived after the trace.
export async function checkSectionFit(frame:Frame,axis:string) {
  const projection=()=>frame.evaluate(()=>{
    const w=window as any, camera=w.camera??w.getCamera(), scene=w.scene??w.getScene();
    camera.updateMatrixWorld(true);
    const origin = new w.THREE.Vector3().project(camera);
    const up = scene.userData.renderSectionAxis==='XZ'
      ? new w.THREE.Vector3(1,0,0) : new w.THREE.Vector3(0,1,0);
    const z = new w.THREE.Vector3(0,0,1).project(camera).sub(origin);
    up.project(camera).sub(origin);
    return {axis:scene.userData.renderSectionAxis,zoom:camera.zoom,dx:z.x,dy:up.y,x:origin.x,y:origin.y};
  });
  const before=await projection();
  expect(before.axis).toBe(axis);
  expect(before.dx).toBeGreaterThan(0);
  expect(before.dy).toBeGreaterThan(0);
  await frame.getByRole('button',{name:'全体表示',exact:true}).click();
  const after=await projection();
  for(const k of ['zoom','dx','dy','x','y'] as const)expect.soft(before[k],axis+' '+k).toBeCloseTo(after[k],7);
}
