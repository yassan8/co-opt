import type * as THREE from 'three';
import { readDarkMode, subscribeAppearance } from '../src/shared/appearance';
import { readLayoutDisplay, subscribeLayoutDisplay } from '../src/shared/layout-display';

const outlines = new Set(['surfaceProfile','apertureStopChevron','semidiaRing','connectionCornerRing','thinLensArrow']);
export function rayLayer(obj: THREE.Object3D) {
  const d = obj.userData;
  return Number(!!(d.isRayLine || d.type==='optical-ray' || d.type==='ray' ||
    d.type==='subsystemRays' || d.type==='nonSequentialRay' || obj.parent?.userData.ghostPath));
}

export function darkBackground(hex: string) {
  if (!hex) return readDarkMode();
  const [r,g,b] = [1,3,5].map(i => {
    const v = parseInt(hex.slice(i,i+2),16) / 255;
    return v <= 0.04045 ? v/12.92 : ((v+0.055)/1.055)**2.4;
  });
  return 0.2126*r + 0.7152*g + 0.0722*b < 0.22;
}

export function installLayoutDisplay(scene: THREE.Scene, renderer: THREE.WebGLRenderer, camera: THREE.Camera) {
  let display = readLayoutDisplay();
  let dark = darkBackground(display.background);
  const brightened = new WeakSet<THREE.Material>();
  const originals = new WeakMap<THREE.Material, Pick<THREE.Material,'transparent'|'depthTest'|'depthWrite'>>();
  const paint = (obj: THREE.Object3D) => {
    const mat = (obj as THREE.Line).material as THREE.LineBasicMaterial;
    if (!mat || Array.isArray(mat)) return;
    if (outlines.has(obj.userData.type) && mat.color) {
      if (dark && mat.color.getHex()===0) {
        brightened.add(mat);
        mat.color.setHex(0xb9c6d5);
      } else if (!dark && brightened.delete(mat)) {
        mat.color.setHex(0);
      }
    }
    if (!rayLayer(obj)) return;
    const original = originals.get(mat);
    if (display.front && !original) {
      originals.set(mat,{transparent:mat.transparent,depthTest:mat.depthTest,depthWrite:mat.depthWrite});
      mat.transparent = true;
      mat.depthTest = mat.depthWrite = false;
      mat.needsUpdate = true;
    } else if (!display.front && original) {
      Object.assign(mat,original);
      originals.delete(mat);
      mat.needsUpdate = true;
    }
  };
  // WebGL draws opaque objects before translucent glass, irrespective of
  // renderOrder. Use the transparent queue and a stable partition by layer.
  renderer.setOpaqueSort?.(()=>0);
  renderer.setTransparentSort?.((a:{object:THREE.Object3D},b:{object:THREE.Object3D})=>rayLayer(a.object)-rayLayer(b.object));
  const apply = (redraw: boolean) => {
    display = readLayoutDisplay();
    dark = darkBackground(display.background);
    const viewport = renderer.domElement.parentElement?.closest<HTMLElement>('.render-window-page');
    if (viewport) {
      viewport.style.setProperty('--ray-background', display.background);
      viewport.style.setProperty('--ray-rule',display.background ? (dark ? '#e0ecff' : '#111827') : '');
    }
    renderer.sortObjects = display.front;
    scene.traverse(paint);
    if (redraw) renderer.render(scene,camera);
  };
  scene.addEventListener('childadded', ({child})=>{ if (dark || display.front) child.traverse(paint); });
  const sync = () => apply(true);
  const stopTheme = subscribeAppearance(sync);
  const stopDisplay = subscribeLayoutDisplay(sync);
  window.addEventListener('pagehide', event => {
    if (!event.persisted) { stopTheme(); stopDisplay(); }
  });
  return () => apply(false);
}
