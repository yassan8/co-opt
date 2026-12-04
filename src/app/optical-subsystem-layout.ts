import * as THREE from 'three';
import type { Configuration } from '../../data/table-configuration';
import { type OpticalSubsystem, subsystemColors } from '../../data/optical-subsystems';
import { drawOpticalSystemSurfaces } from '../../optical/system-renderer';
import { subsystemGeometry } from '../../data/subsystem-geometry';

export function buildSubsystemLayout(config: Configuration, groups: OpticalSubsystem[], links: boolean) {
  const assembly = new THREE.Group();
  assembly.name = 'coopt-optical-subsystems';
  const { connections, routeFaces, rowOrigins, resolveFrames } = subsystemGeometry(config,groups);
  groups.forEach((group, index) => {
    if (!group.visible) return;
    const part = new THREE.Group();
    part.name = group.name;
    part.userData.type = 'opticalSubsystem';
    if (group.source === 'rows') {
      const scene = new THREE.Scene();
      drawOpticalSystemSurfaces({ scene, opticalSystemData: group.rows, surfaceOrigins: rowOrigins.get(group.id), showSemidiaRing: true, showSurfaceOrigins: false });
      part.add(...[...scene.children]);
      part.applyMatrix4(resolveFrames(group)!.pose);
    } else {
      const surfaces = routeFaces.get(group.id)!;
      const edge = new THREE.LineBasicMaterial({ color: subsystemColors[index % subsystemColors.length] });
      if (links && surfaces.length) part.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(surfaces.map(s => s.position)), edge));
      for (const surface of surfaces) {
        const f = surface.fields, ape = f.get('APE');
        const rx = Number(f.get('REX')?.[0] ?? f.get('CIR')?.[0] ?? ape?.[1]);
        const ry = Number(f.get('REY')?.[0] ?? f.get('CIR')?.[0] ?? ape?.[2]);
        if (!(rx > 0 && ry > 0 && Number.isFinite(rx + ry))) continue;
        const rect = f.has('APT') ? f.get('APT')?.[0] === 'REC' : !f.has('CIR') && ape?.[6] === '2';
        const cy = Number(f.get('CUY')?.[0] ?? 0), cx = f.get('SUT')?.[0]?.includes('A') ? Number(f.get('CUX')?.[0] ?? cy) : cy;
        const sag = (x: number, y: number) => {
          const asphere = surface.asphere;
          if (!asphere || asphere.mode === 'none') return (cx * x * x + cy * y * y) / (1 + Math.sqrt(Math.max(0, 1 - (cx * x) ** 2 - (cy * y) ** 2)));
          const r = Math.hypot(x,y);
          const base = cy*r*r / (1 + Math.sqrt(1 - (1 + asphere.conic) * (cy*r)**2));
          return asphere.coefficients.reduce((value,coefficient,i)=>value+coefficient*r**(2*i+(asphere.mode==='even'?4:3)),base);
        };
        const point = (x: number, y: number) => new THREE.Vector3(x, y, sag(x, y)).applyMatrix4(surface.frame);
        const rim = rect ? [[-rx, -ry], [rx, -ry], [rx, ry], [-rx, ry]].map(([x, y]) => point(x, y))
          : Array.from({ length: 64 }, (_, i) => point(rx * Math.cos(i * Math.PI / 32), ry * Math.sin(i * Math.PI / 32)));
        if (rim.every(p=>Number.isFinite(p.x+p.y+p.z))) {
          const ring = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(rim), edge);
          ring.name = surface.label; part.add(ring);
        }
        for (const [x, y] of [[rx, 0], [0, ry]]) {
          const curve = Array.from({ length: 25 }, (_, i) => point(x * (i / 12 - 1), y * (i / 12 - 1)));
          if (curve.every(p=>Number.isFinite(p.x+p.y+p.z))) part.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(curve), edge));
        }
      }
    }
    assembly.add(part);
  });
  if (links) for (const connection of connections) {
    const from = groups.find(g => g.visible && g.id === connection.from);
    const to = groups.find(g => g.visible && g.id === connection.to);
    if (!from || !to) continue;
    const start = new THREE.Vector3().setFromMatrixPosition(resolveFrames(from)!.exit);
    const end = new THREE.Vector3().setFromMatrixPosition(resolveFrames(to)!.entrance);
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([start, end]), new THREE.LineBasicMaterial({ color: 0x64748b }));
    line.name = from.name + ' → ' + to.name;
    assembly.add(line);
  }
  return assembly;
}
