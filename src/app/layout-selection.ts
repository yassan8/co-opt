import { Vector3, type Camera, type Line, type Scene } from 'three';
import type { LensTarget } from '../../data/configuration-lens-values';

const eventName = 'coopt:layout-surface-selection';
type LensHost = Window & { __cooptLensTarget?: LensTarget | null };

// Selection is per editor window. A late-opening drawing can read it without
// writing to the design, local storage or the optical redraw queue.
export function layoutSelectionHost(): LensHost {
  try {
    const host = window.parent !== window ? window.parent : window.opener;
    if (host && !host.closed && host.location.origin === window.location.origin) return host;
  } catch { /* A standalone drawing may have a cross-origin opener. */ }
  return window;
}

export function publishLayoutSelection(next: LensTarget | null) {
  (window as LensHost).__cooptLensTarget = next;
  window.dispatchEvent(new Event(eventName));
}

export function watchLayoutSelection(host: LensHost, redraw: () => void) {
  host.addEventListener(eventName, redraw);
  const release = () => host.removeEventListener(eventName, redraw);
  window.addEventListener('pagehide', release);
  return () => {
    release();
    window.removeEventListener('pagehide', release);
  };
}

const profiles = new Set(['surfaceProfile','apertureStopChevron']);
const rims = new Set(['semidiaRing','apertureRect']);

// Use the exact curves already generated for the drawing (including decenter,
// aspheres and stops). A screen-space stroke works in WebGL and canvas mode.
export function projectSelection(svg: SVGSVGElement, scene: Scene, camera: Camera,
    target: LensTarget | null | undefined, width: number, height: number) {
  const paths: string[] = [];
  if (target && width && height) {
    const point = new Vector3();
    const section = scene.userData.renderSectionAxis;
    scene.traverseVisible(object => {
      const d = object.userData;
      if (!profiles.has(d.type) && !rims.has(d.type)) return;
      if (!object.layers.test(camera.layers) || (section && d.profileType && d.profileType !== section)) return;
      const line = object as Line;
      const index = d.surfaceIndex0 ?? d.surfaceIndex - 1;
      const owner = object.parent?.userData;
      if ((owner?.layoutGroupId ?? 'sequential') !== target.groupId ||
          owner?.layoutSurfaceIds?.[index] !== target.surfaceId) return;
      const mat = line.material;
      if (!Array.isArray(mat) && (!mat.visible || mat.opacity === 0)) return;
      const pos = line.geometry?.getAttribute('position');
      if (!pos || pos.count < 2) return;
      line.updateWorldMatrix(true, false);
      let path = '';
      for (let i = 0; i < pos.count; i++) {
        point.fromBufferAttribute(pos,i).applyMatrix4(line.matrixWorld).project(camera);
        if (!Number.isFinite(point.x + point.y)) return;
        path += (i ? 'L' : 'M') + ((1+point.x)*width/2).toFixed(2) + ' ' + ((1-point.y)*height/2).toFixed(2);
      }
      paths.push(path + (line.type === 'LineLoop' ? 'Z' : ''));
    });
  }
  const path = paths.join('');
  if (path && target) svg.dataset.surfaceId = target.surfaceId;
  else delete svg.dataset.surfaceId;
  for (const stroke of svg.querySelectorAll('path')) {
    if (stroke.getAttribute('d') !== path) stroke.setAttribute('d', path);
  }
}
