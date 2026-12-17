import * as THREE from 'three';
import type { resolveOptalixLayout } from '../../import-export/optalix-interferometer';
import { addSubsystemSolids, type SubsystemOptions } from './subsystem-solids';

type Surface = ReturnType<typeof resolveOptalixLayout>[number];
export type RouteFace = {
  index: number;
  surface: Surface;
  rim: THREE.Vector3[];
  duplicate?: boolean;
  rect: boolean;
  rx: number;
  ry: number;
  cx: number;
  cy: number;
  objects: THREE.Object3D[];
};

const key = (p: THREE.Vector3) => p.toArray().map(v => Math.round(v*1e5)).join(',');
function physicalFace(face: RouteFace) {
  // A return traversal can reverse the sign of both the normal and curvature.
  // Use physical coordinates (10 nm precision), independent of traversal order.
  return key(face.surface.position)+'/'+face.rim.map(key).sort().join('/');
}

export function routeMedium(surface: Surface) {
  const name = (surface.fields.get('GLA')?.[0] || 'AIR').toUpperCase();
  return ['0','AIR','VACUUM','MIRROR','REFL','REFLECT'].includes(name) ? 'AIR' : name;
}

function joinRims(part: THREE.Group, front: RouteFace, back: RouteFace, stroke: THREE.LineBasicMaterial, section: boolean) {
  const endpoints = (f: RouteFace) => Array.from({length:4},(_,i) =>
    f.rim[(i*2 + (!section && front.rect && back.rect ? 1 : 0))*f.rim.length/8]);
  const a = endpoints(front);
  const b = endpoints(back);
  // The two aperture frames may have different handedness in a folded path.
  // Match the cyclic ordering and direction with the shortest total distance.
  let best = Infinity;
  let matched = b;
  for (const step of [1,-1]) for (let offset = 0; offset < 4; offset++) {
    const points = a.map((_,i) => b[(offset+step*i+4)%4]);
    const d = points.reduce((sum,p,i) => sum+p.distanceToSquared(a[i]),0);
    if (d < best) { best = d; matched = points; }
  }
  const differentRadii = !front.rect && !back.rect &&
    Math.abs(front.rx-front.ry)<1e-7 && Math.abs(back.rx-back.ry)<1e-7 &&
    Math.abs(front.rx-back.rx)>1e-6 && Math.abs(front.surface.normal.dot(back.surface.normal))>1-1e-8;
  for (let i=0; i<4; i++) {
    const path = [a[i], matched[i]];
    if (differentRadii) {
      const larger = front.rx > back.rx ? 0 : 1;
      const axis = front.surface.normal;
      const offset = path[1-larger].clone().sub(path[larger]).dot(axis);
      path.splice(1,0,path[larger].clone().addScaledVector(axis,offset));
    }
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(path),stroke);
    line.userData = {type:'connectionLine', layoutFeature:'surfaces', surfaceIndex0:front.index,
      frontId:front.surface.id, backId:back.surface.id, edge:i};
    part.add(line);
  }
}

export function connectRouteFaces(part: THREE.Group, surfaces: Surface[], faces: Map<number,RouteFace>,
    seen: Set<string>, options: SubsystemOptions) {
  const keys = new Map<number,string>();
  for (const [index,face] of faces) keys.set(index,physicalFace(face));
  const frames = new Map<number,THREE.Matrix4>();
  const rows = surfaces.map(() => ({material:'AIR',semidia:0,apertureShape:'Circular'}));
  const stroke = new THREE.LineBasicMaterial({color:0x477088, transparent:true,opacity:0.82});
  for (const [index,front] of faces) {
    const row = rows[index];
    row.semidia = front.rx;
    row.apertureShape = front.rect ? 'Rectangular' : 'Circular';
    const back = faces.get(index+1);
    const glass = routeMedium(front.surface);
    // Only immediate neighbours in the same physical piece qualify. Never
    // bridge an air gap, an absent face, or the split between two routes.
    if (!back || glass==='AIR' || front.surface.position.distanceTo(back.surface.position)<1e-7) continue;
    const span = glass + ':' + [keys.get(index),keys.get(index+1)].sort().join('|');
    if (seen.has(span)) continue;
    seen.add(span);
    row.material = glass;
    frames.set(index,front.surface.frame);
    joinRims(part,front,back,stroke,!!options.axis);
  }
  addSubsystemSolids(part, rows, options, frames);
  for (const [i,face] of faces) {
    const id = keys.get(i)!;
    face.duplicate = seen.has(id);
    if (face.duplicate) for (const child of face.objects) child.visible = false;
    seen.add(id);
  }
}
