import * as THREE from 'three';
import { rayLayer } from './layout-display';

// Camera bounds follow the displayed canvas. Renderer.getSize() can contain
// rounded CSS dimensions, especially for fractional MDI heights in WebKit.
export function layoutViewportSize(renderer: Pick<THREE.WebGLRenderer, 'domElement' | 'getSize'>) {
  const rect = renderer.domElement?.getBoundingClientRect?.();
  if (rect && rect.width > 0 && rect.height > 0) return new THREE.Vector2(rect.width, rect.height);
  return renderer.getSize(new THREE.Vector2());
}

/**
 * Use the same scene, camera and traced vertices when WebGL2 is unavailable.
 * In software mode large 3D surfaces use their exact profile and rim lines.
 * Only small meshes (section fills, arrows, etc.) need triangle rasterization.
 */
export function createCanvasRenderer() {
  const canvas = document.createElement('canvas');
  canvas.dataset.layoutBackend = 'canvas2d';
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D unavailable');
  const size = new THREE.Vector2(300, 150);
  const clearColor = new THREE.Color();
  const vp = new THREE.Matrix4(), projection = new THREE.Matrix4();
  const point = new THREE.Vector3();
  const stats = { frame: 0, calls: 0, lines: 0, triangles: 0, points: 0 };
  let ratio = 1, alpha = 0;
  function setSize(width: number, height: number, style = true) {
    size.set(width, height);
    canvas.width = Math.floor(width * ratio);
    canvas.height = Math.floor(height * ratio);
    if (style) {
      canvas.style.width = width + 'px';
      canvas.style.height = height + 'px';
    }
  }
  function clear() {
    ctx!.clearRect(0, 0, canvas.width, canvas.height);
    if (alpha > 0) {
      ctx!.globalAlpha = alpha;
      ctx!.fillStyle = clearColor.getStyle();
      ctx!.fillRect(0, 0, canvas.width, canvas.height);
      ctx!.globalAlpha = 1;
    }
  }
  const render = (scene: THREE.Scene, camera: THREE.Camera) => {
    clear();
    stats.frame++;
    stats.calls = stats.lines = stats.triangles = stats.points = 0;
    scene.updateMatrixWorld();
    camera.updateWorldMatrix(true, false);
    vp.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const w = canvas.width / 2, h = canvas.height / 2;
    const objects: THREE.Object3D[] = [];
    scene.traverseVisible(obj => {
      if (camera.layers.test(obj.layers) && ('material' in obj)) objects.push(obj);
    });
    // Paint transparent fills first, then the outlines, rays and labels.
    objects.sort((a, b) => (api.sortObjects && rayLayer(a) - rayLayer(b)) || a.renderOrder - b.renderOrder || Number('isMesh' in b) - Number('isMesh' in a));
    for (const obj of objects) {
      const drawable = obj as THREE.Mesh | THREE.Line | THREE.Sprite;
      const mat = (Array.isArray(drawable.material) ? drawable.material[0] : drawable.material) as THREE.MeshBasicMaterial;
      if (!mat?.visible || mat.opacity <= 0) continue;
      projection.multiplyMatrices(vp, obj.matrixWorld);
      ctx.globalAlpha = mat.opacity;
      ctx.strokeStyle = ctx.fillStyle = mat.color?.getStyle() ?? '#555';
      ctx.lineWidth = ratio;
      if (obj instanceof THREE.Sprite) {
        const img = obj.material.map?.image;
        if (img instanceof HTMLCanvasElement) {
          point.set(0, 0, 0).applyMatrix4(projection);
          const scale = obj.getWorldScale(new THREE.Vector3());
          const dw = scale.x * camera.projectionMatrix.elements[0] * w;
          const dh = scale.y * camera.projectionMatrix.elements[5] * h;
          ctx.drawImage(img, (1+point.x)*w - obj.center.x*dw, (1-point.y)*h - (1-obj.center.y)*dh, dw, dh);
        }
        continue;
      }
      const geo = drawable.geometry;
      const pos = geo?.getAttribute('position');
      if (!pos) continue;
      const index = geo.index;
      const start = geo.drawRange.start;
      const end = Math.min(index?.count ?? pos.count, start + geo.drawRange.count);
      const mesh = obj instanceof THREE.Mesh;
      if (mesh && end - start > 12000 && obj.userData.type !== 'renderWindowDirectFill') continue;
      const line = obj instanceof THREE.Line;
      if (!mesh && !line) continue;
      const segments = obj instanceof THREE.LineSegments;
      // Closed arrow solids have front and back triangles with opposite winding.
      const solid = mesh && mat.opacity === 1;
      ctx.beginPath();
      for (let i = start; i < end; i++) {
        const j = index ? index.getX(i) : i;
        point.fromBufferAttribute(pos, j).applyMatrix4(projection);
        const x = (1 + point.x) * w, y = (1 - point.y) * h;
        if (i === start || (segments && (i-start)%2 === 0) || (mesh && (i-start)%3 === 0)) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
        if (mesh && (i-start)%3 === 2) {
          ctx.closePath();
          if (solid) { ctx.fill(); ctx.beginPath(); }
        }
      }
      if (mesh) {
        ctx.fill();
        stats.triangles += Math.floor((end-start)/3);
      } else {
        if (obj instanceof THREE.LineLoop) ctx.closePath();
        ctx.stroke();
        stats.lines += segments ? (end-start)/2 : end-start-1;
      }
      stats.calls++;
    }
    ctx.globalAlpha = 1;
  };
  const api = {
    domElement: canvas, info: {render: stats}, shadowMap: { enabled: false }, sortObjects: false,
    setClearColor(color: THREE.ColorRepresentation, opacity = 1) { clearColor.set(color); alpha = opacity; },
    getPixelRatio: () => ratio,
    setPixelRatio(value: number) { ratio = value; setSize(size.x, size.y, false); },
    setSize, getSize: (target: THREE.Vector2) => target.copy(size),
    clear, render, dispose() { canvas.width = canvas.height = 0; },
  };
  return api;
}

export function createLayoutRenderer(options: THREE.WebGLRendererParameters): THREE.WebGLRenderer {
  try {
    const renderer = new THREE.WebGLRenderer(options);
    renderer.domElement.dataset.layoutBackend = 'webgl2';
    return renderer;
  } catch (error) {
    console.warn('WebGL2 unavailable. Drawing optical profiles and rays in Canvas 2D.', error);
    // The legacy scene API only needs the size, clear, render and disposal methods above.
    return createCanvasRenderer() as unknown as THREE.WebGLRenderer;
  }
}
