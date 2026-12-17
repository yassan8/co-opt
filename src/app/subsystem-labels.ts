import * as THREE from 'three';
import { addLayoutLabel } from '../../optical/system-renderer';
import { isInSection } from '../../optical/section-plane';
import { calculatePrincipalPointPositions } from '../../raytracing/core/ray-paraxial';
import { type RouteFace, routeMedium } from './route-prescription-layout';
import type { SubsystemOptions } from './subsystem-solids';

function principalPoints(group: RouteFace[], wavelengthUm: number, annotate: (text: string,p: THREE.Vector3) => void) {
  const first = group[0].surface, last = group[group.length-1].surface;
  const axis = last.position.clone().sub(first.position).normalize();
  // Isolate complete, coaxial refractive groups only. Do not attribute a
  // cardinal plane to a fold, an oblique splitter, or a plate with no power.
  if (group.some(({surface:s}) => Math.abs(s.normal.dot(axis)) < 1-1e-9
    || s.position.clone().sub(first.position).cross(axis).length() > 1e-6
    || s.fields.get('SUT')?.[0]?.includes('M'))) return;
  const toric = group.some(f => Math.abs(f.cx-f.cy) > 1e-8);
  for (const x of (toric ? [true,false] : [false])) {
    const curvatures = group.map(f => (x ? f.cx : f.cy)*Math.sign(f.surface.normal.dot(axis)));
    if (curvatures.every(c => Math.abs(c)<1e-9)) continue;
    const system = [
      {'object type':'Object', thickness:Infinity, radius:Infinity, material:'AIR'},
      ...group.map(({surface:s},i) => ({
        radius:curvatures[i] ? 1/curvatures[i] : Infinity,
        thickness:group[i+1]?.surface.position.distanceTo(s.position) ?? 0,
        material:routeMedium(s), surfType:'Spherical',
      })),
      {'object type':'Image', thickness:0, radius:Infinity, material:'AIR'},
    ];
    const result = calculatePrincipalPointPositions(system,wavelengthUm);
    if (!result || !Number.isFinite(result.frontPrincipalFromFirstSurfaceMm+result.rearPrincipalFromLastSurfaceMm)) continue;
    const suffix = toric ? (x ? 'x' : 'y') : '';
    annotate('H'+suffix, first.position.clone().addScaledVector(axis, result.frontPrincipalFromFirstSurfaceMm));
    annotate('H′'+suffix, last.position.clone().addScaledVector(axis, result.rearPrincipalFromLastSurfaceMm));
  }
}

export function labelRoute(part: THREE.Group, faces: Map<number, RouteFace>, options: SubsystemOptions,
    wavelengthUm: number, labels: THREE.Sprite[]) {
  if (!options.numbers && !options.labels && !options.principal) return;
  const visible = (p: THREE.Vector3) => !options.axis || isInSection(p, options.axis);
  for (const [i,face] of faces) {
    const {surface} = face;
    if (face.duplicate) continue;
    if ((options.numbers || options.labels) && visible(surface.position)) {
      const number = options.numbers ? 'S'+surface.id : '';
      const label = options.labels ? surface.label.split(';')[0].trim() : '';
      const text = [number,label].filter(Boolean).join(' · ');
      if (text) addLayoutLabel(part,text,surface.position,labels,'surface', i%2 ? 25 : 46);
    }
    if (!options.principal || routeMedium(surface)==='AIR' ||
        (faces.has(i-1) && routeMedium(faces.get(i-1)!.surface)!=='AIR')) continue;
    const group = [face];
    let j=i+1;
    while (faces.has(j) && routeMedium(group[group.length-1].surface)!=='AIR') group.push(faces.get(j++)!);
    if (routeMedium(group[group.length-1].surface)!=='AIR') continue;
    principalPoints(group,wavelengthUm,(name,point) => {
      if (visible(point)) addLayoutLabel(part,name,point,labels,'principal',name.includes('′') ? -42 : -22);
    });
  }
}
