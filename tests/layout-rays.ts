import type {Frame} from '@playwright/test';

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
