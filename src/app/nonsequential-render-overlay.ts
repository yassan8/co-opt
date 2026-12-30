import { layoutViewportSize } from '../../core/layout-renderer';
import { displayColour, readPalette } from '../shared/optical-palette';
import { applyLayoutVisibility, layoutFeature, layoutVisibilityEvent, layoutVisibilityKey, readLayoutVisibility } from './optical-layout-visibility';
import { beginExecution, currentExecution, executionSnapshot } from '../shared/execution';
import { buildSubsystemRays, layoutRayInputs } from './subsystem-layout-rays';
import { buildSubsystemLayout, drawingTopology } from './optical-subsystem-layout';
import { drawingOptions, drawingOptionsEvent } from './subsystem-solids';
import { opticalSubsystems } from '../../data/optical-subsystems';
import * as THREE from 'three';
import { projectChannelName } from '../../utils/local-storage-gateway.ts';
import { resolveComponentTransform, type CoherentAssemblyDesign } from '../../analysis/coherent-assembly.ts';
import { buildCoherentRenderConnectionOverlay } from '../../analysis/coherent-render-connections.ts';
import { NONSEQUENTIAL_TRACE_CHANNEL, runNonSequentialTrace, type NonSequentialTraceResult } from '../../analysis/nonsequential-trace.ts';
import { runPortRoutedTrace, type PortRoutedTraceResult, type RayLaunchPattern } from '../../analysis/port-routed-trace.ts';
import { readActiveConfiguration, readActiveCoherentDesign, subscribeActiveCoherentDesign, type ActiveCoherentDesignSnapshot } from '../../data/coherent-config-store.ts';
import { drawOpticalSystemSurfaces } from '../../optical/system-renderer.ts';
import { restrictOpticalGroupToSection, type SectionAxis } from '../../optical/section-plane';

const GROUP_NAME = 'coopt-non-sequential-assembly';
const CONNECTION_GROUP_NAME = 'coopt-design-connections';
export const RENDER_CONNECTIONS_STORAGE_KEY = 'coopt.render.showPortConnections';
export const RENDER_CONNECTIONS_VISIBILITY_EVENT = 'coopt:render-connections-visibility';
export const DESIGN_CONNECTION_SELECTED_EVENT = 'coopt:design-connection-selected';
export const OPTICAL_ROUTE_SELECTED_EVENT = 'coopt:optical-route-selected';
export const RENDER_SELECTED_ROUTE_STORAGE_KEY = 'coopt.render.selectedOpticalRoute';
export const PORT_ROUTED_RENDER_STATUS_EVENT = 'coopt:port-routed-render-status';
export const SUBSYSTEM_RAY_STATUS_EVENT='coopt:subsystem-ray-status';
export const RENDER_OPTICAL_RAY_COUNT_STORAGE_KEY = 'coopt.render.opticalSystemRayCount';
export const RENDER_RAY_LAUNCH_PATTERN_STORAGE_KEY = 'coopt.render.rayLaunchPattern';
export const RENDER_RAY_SAMPLING_EVENT = 'coopt:render-ray-sampling';
export type RenderRayLaunchPattern = RayLaunchPattern;

export interface RenderRaySamplingDetail {
  rayCount?: number;
  launchPattern?: RenderRayLaunchPattern;
}

export interface PortRoutedRenderStatusDetail {
  active: boolean;
  state: 'idle' | 'tracing' | 'ready' | 'error';
  rayCount: number;
  routeCount: number;
  message?: string;
}

function normalizeRenderRayCount(value: unknown): number {
  const count = Math.round(Number(value ?? 9));
  return Number.isFinite(count) ? Math.max(1, count) : 9;
}

function normalizeRenderRayLaunchPattern(value: unknown): RenderRayLaunchPattern {
  return value === 'random' || value === 'grid' ? value : 'circle';
}

interface OverlayPayload {
  result?: NonSequentialTraceResult | null;
  design: CoherentAssemblyDesign;
  revision: number;
}

interface OverlayDrawOptions {
  showConnections?: boolean;
  showLabels?: boolean;
  selectedConnectionId?: string | null;
  selectedRouteId?: string | null;
  fitAssembly?: boolean;
}

function adaptPortRoutedRenderResult(result: PortRoutedTraceResult): NonSequentialTraceResult {
  return {
    segments: result.segments.map((segment) => ({
      rayId: segment.rayId,
      parentRayId: null,
      startMm: segment.fromMm,
      endMm: segment.toMm,
      wavelengthNm: segment.wavelengthNm,
      powerW: segment.powerW,
      surfaceId: `${segment.routeId}:${segment.kind}`,
      history: `${segment.routeId}:${segment.direction}:${segment.sequence + 1}`,
    })),
    detectors: [], spectrumLines: [], ghostPaths: [],
    energy: {
      emittedPowerW: result.energy.launchedPowerW,
      detectedRayPowerW: result.energy.detectedPowerW,
      escapedPowerW: result.energy.lostPowerW,
      absorbedPowerW: 0,
      truncatedPowerW: 0,
    },
    generatedRayCount: result.routeMetrics.reduce((sum, route) => sum + route.launchedRays, 0),
    terminatedRayCount: result.routeMetrics.reduce((sum, route) => sum + route.reachedRays, 0),
    warnings: result.warnings,
    revision: result.revision,
    quality: 'preview',
  };
}

function disposeObject(object: THREE.Object3D): void {
  object.traverse((child) => {
    const mesh = child as THREE.Mesh;
    mesh.geometry?.dispose?.();
    const materials = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    materials.forEach((material: any) => {
      material.map?.dispose?.();
      material.dispose?.();
    });
  });
}

function wavelengthColor(wavelengthNm: number): THREE.Color {
  const wavelength = Math.max(380, Math.min(780, wavelengthNm));
  let red = 0; let green = 0; let blue = 0;
  if (wavelength < 440) { red = -(wavelength - 440) / 60; blue = 1; }
  else if (wavelength < 490) { green = (wavelength - 440) / 50; blue = 1; }
  else if (wavelength < 510) { green = 1; blue = -(wavelength - 510) / 20; }
  else if (wavelength < 580) { red = (wavelength - 510) / 70; green = 1; }
  else if (wavelength < 645) { red = 1; green = -(wavelength - 645) / 65; }
  else red = 1;
  return new THREE.Color(red, green, blue);
}

function applyComponentTransform(object: THREE.Object3D, transform: ReturnType<typeof resolveComponentTransform>): void {
  object.position.set(transform.positionMm.x, transform.positionMm.y, transform.positionMm.z);
  object.rotation.set(
    THREE.MathUtils.degToRad(transform.rotationDeg.x),
    THREE.MathUtils.degToRad(transform.rotationDeg.y),
    THREE.MathUtils.degToRad(transform.rotationDeg.z),
    'XYZ',
  );
}

function addSourceHousing(
  group: THREE.Group,
  design: CoherentAssemblyDesign,
  item: CoherentAssemblyDesign['components'][number],
  transform: ReturnType<typeof resolveComponentTransform>,
  width: number,
  height: number,
  depth: number,
): void {
  const housing = new THREE.Group();
  housing.name = `nonseq-${item.id}`;
  housing.userData = { type: 'nonSequentialComponent', componentId: item.id, componentKind: item.kind };
  applyComponentTransform(housing, transform);

  const radius = Math.max(0.15, Math.min(width, height) * 0.38);
  const endDepth = Math.min(depth * 0.18, Math.max(0.6, depth * 0.075));
  const collarDepth = Math.min(depth * 0.24, Math.max(0.8, depth * 0.14));
  const bodyDepth = Math.max(0.01, depth - collarDepth);
  const bodyGeometry = new THREE.CylinderGeometry(radius, radius, bodyDepth, 48);
  bodyGeometry.rotateX(Math.PI / 2);
  const body = new THREE.Mesh(
    bodyGeometry,
    new THREE.MeshPhongMaterial({ color: 0x0e7490, transparent: true, opacity: 0.78, shininess: 65, depthWrite: false }),
  );
  body.add(new THREE.LineSegments(
    new THREE.EdgesGeometry(bodyGeometry, 28),
    new THREE.LineBasicMaterial({ color: 0x164e63, transparent: true, opacity: 0.92 }),
  ));
  body.position.z = -collarDepth / 2;
  housing.add(body);

  const capGeometry = new THREE.CylinderGeometry(radius * 1.04, radius * 1.04, endDepth, 48);
  capGeometry.rotateX(Math.PI / 2);
  const capMaterial = new THREE.MeshPhongMaterial({ color: 0x1e293b, shininess: 45 });
  const rearCap = new THREE.Mesh(capGeometry, capMaterial);
  rearCap.position.z = -depth / 2 + endDepth / 2;
  housing.add(rearCap);

  const collarGeometry = new THREE.CylinderGeometry(radius * 0.72, radius * 0.72, collarDepth, 40);
  collarGeometry.rotateX(Math.PI / 2);
  const collar = new THREE.Mesh(collarGeometry, new THREE.MeshPhongMaterial({ color: 0x334155, shininess: 70 }));
  collar.position.z = depth / 2 - collarDepth / 2;
  housing.add(collar);

  const apertureRadius = Math.max(0.08, Math.min(radius * 0.42, Number(item.dimensions.apertureDiameterMm ?? radius) * 0.5));
  const apertureGeometry = new THREE.CylinderGeometry(apertureRadius, apertureRadius, Math.max(0.04, depth * 0.006), 40);
  apertureGeometry.rotateX(Math.PI / 2);
  const aperture = new THREE.Mesh(
    apertureGeometry,
    new THREE.MeshBasicMaterial({ color: 0x07111f, side: THREE.DoubleSide }),
  );
  // The visible aperture and the traced source share the physical Emit plane.
  aperture.userData.layoutFeature = 'apertures';
  aperture.position.z = depth / 2;
  housing.add(aperture);
  const apertureRing = new THREE.Mesh(
    new THREE.TorusGeometry(apertureRadius * 1.16, Math.max(0.035, apertureRadius * 0.11), 10, 36),
    new THREE.MeshBasicMaterial({ color: 0x67e8f9 }),
  );
  apertureRing.userData.layoutFeature = 'apertures';
  apertureRing.position.z = depth / 2 + 0.01;
  housing.add(apertureRing);

  const sourceSpec = (design.sources ?? [design.source]).find((source) => (source.componentId ?? source.id) === item.id);
  const isFrequencyComb = sourceSpec?.kind === 'frequency-comb'
    || String(item.metadata?.surfaceType ?? '').toLowerCase().includes('frequencycomb');
  if (isFrequencyComb) {
    // Spectral rings distinguish a comb source without changing its physical
    // envelope or suggesting a fictitious optical surface.
    const colors = [0x7c3aed, 0x2563eb, 0x16a34a, 0xf59e0b, 0xdc2626];
    colors.forEach((color, index) => {
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(radius * 1.018, Math.max(0.035, radius * 0.035), 8, 36),
        new THREE.MeshBasicMaterial({ color }),
      );
      ring.position.z = -depth * 0.26 + index * depth * 0.065;
      housing.add(ring);
    });
  }

  group.add(housing);
}

function addBeamSplitterHousing(
  group: THREE.Group,
  design: CoherentAssemblyDesign,
  item: CoherentAssemblyDesign['components'][number],
  transform: ReturnType<typeof resolveComponentTransform>,
  width: number,
  height: number,
  depth: number,
): void {
  const model = String(item.metadata?.beamSplitterModel ?? design.beamSplitter?.model ?? 'ideal').toLowerCase();
  const reflectionPort = String(item.metadata?.reflectionPort ?? design.beamSplitter?.reflectionPort ?? 'reflect').toLowerCase();
  const diagonalAngle = reflectionPort === 'recombine' ? Math.PI / 4 : -Math.PI / 4;
  const diagonalNormalLocal = reflectionPort === 'recombine'
    ? new THREE.Vector3(Math.SQRT1_2, 0, Math.SQRT1_2)
    : new THREE.Vector3(-Math.SQRT1_2, 0, Math.SQRT1_2);
  const housing = new THREE.Group();
  housing.name = `nonseq-${item.id}`;
  housing.userData = { type: 'nonSequentialComponent', componentId: item.id, componentKind: item.kind, beamSplitterModel: model };
  applyComponentTransform(housing, transform);

  const bodyColor = model === 'cube' ? 0x67a9d8 : 0x94a3b8;
  if (model !== 'ideal') {
    const bodyDepth = model === 'plate'
      ? Math.max(0.01, Number(item.metadata?.substrateThicknessMm) || depth)
      : depth;
    const geometry = new THREE.BoxGeometry(width, height, bodyDepth);
    const body = new THREE.Mesh(
      geometry,
      new THREE.MeshPhongMaterial({
        color: bodyColor,
        transparent: true,
        opacity: model === 'cube' ? 0.24 : 0.18,
        side: THREE.DoubleSide,
        depthWrite: false,
        shininess: 75,
      }),
    );
    // A plate is physically tilted inside the external optical-axis frame.
    // Cube faces remain orthogonal to the four external beam ports.
    if (model === 'plate' || model === 'pellicle') body.rotation.y = diagonalAngle;
    if (model === 'plate') {
      // The component origin is the coated front surface. The substrate sits
      // behind it instead of straddling the optical interaction plane.
      body.position.copy(diagonalNormalLocal).multiplyScalar(bodyDepth * 0.5);
    }
    body.add(new THREE.LineSegments(
      new THREE.EdgesGeometry(geometry),
      new THREE.LineBasicMaterial({ color: 0x334155, transparent: true, opacity: 0.88 }),
    ));
    housing.add(body);
  }

  const splitterSpan = model === 'cube'
    ? Math.SQRT2 * Math.max(width, depth) * 0.98
    : width * 0.98;
  const splitterPlane = new THREE.Mesh(
    new THREE.PlaneGeometry(splitterSpan, height * 0.96),
    new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: model === 'ideal' ? 0.45 : 0.34,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  );
  // The diagonal follows reflectionPort; routed rays intersect this same plane
  // before either crossing it or reflecting by 90 degrees.
  splitterPlane.userData.layoutFeature = 'surfaces';
  splitterPlane.rotation.y = diagonalAngle;
  housing.add(splitterPlane);
  group.add(housing);
}

function addGratingGrooveOverlay(
  mesh: THREE.Mesh,
  design: CoherentAssemblyDesign,
  item: CoherentAssemblyDesign['components'][number],
  width: number,
  height: number,
  depth: number,
): void {
  const grating = design.grating?.componentId === item.id ? design.grating : null;
  const rawDirection = grating?.grooveDirection ?? {
    x: Number(item.metadata?.grooveDirectionX) || 0,
    y: Number(item.metadata?.grooveDirectionY) || 1,
    z: Number(item.metadata?.grooveDirectionZ) || 0,
  };
  const grooveDirection = new THREE.Vector2(Number(rawDirection.x) || 0, Number(rawDirection.y) || 0);
  if (grooveDirection.lengthSq() < 1e-12) grooveDirection.set(0, 1);
  grooveDirection.normalize();
  const acrossGrooves = new THREE.Vector2(-grooveDirection.y, grooveDirection.x);
  const halfWidth = width * 0.5;
  const halfHeight = height * 0.5;
  const acrossExtent = Math.abs(acrossGrooves.x) * halfWidth + Math.abs(acrossGrooves.y) * halfHeight;
  const lineCount = 11;
  const positions: number[] = [];

  const clipAxis = (
    center: number,
    direction: number,
    halfExtent: number,
    interval: { min: number; max: number },
  ): boolean => {
    if (Math.abs(direction) < 1e-12) return Math.abs(center) <= halfExtent + 1e-9;
    const a = (-halfExtent - center) / direction;
    const b = (halfExtent - center) / direction;
    interval.min = Math.max(interval.min, Math.min(a, b));
    interval.max = Math.min(interval.max, Math.max(a, b));
    return interval.max >= interval.min;
  };

  for (let index = 0; index < lineCount; index += 1) {
    const offset = -acrossExtent + (2 * acrossExtent * index) / (lineCount - 1);
    const center = acrossGrooves.clone().multiplyScalar(offset);
    const interval = { min: Number.NEGATIVE_INFINITY, max: Number.POSITIVE_INFINITY };
    if (!clipAxis(center.x, grooveDirection.x, halfWidth * 0.94, interval)) continue;
    if (!clipAxis(center.y, grooveDirection.y, halfHeight * 0.94, interval)) continue;
    const start = center.clone().addScaledVector(grooveDirection, interval.min);
    const end = center.clone().addScaledVector(grooveDirection, interval.max);
    const faceZ = depth * 0.5 + Math.max(0.015, depth * 0.004);
    positions.push(start.x, start.y, faceZ, end.x, end.y, faceZ);
  }

  const grooveGeometry = new THREE.BufferGeometry();
  grooveGeometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  const grooves = new THREE.LineSegments(
    grooveGeometry,
    new THREE.LineBasicMaterial({ color: 0xfacc15, transparent: true, opacity: 0.92, depthTest: false }),
  );
  grooves.name = `nonseq-${item.id}-grooves`;
  grooves.renderOrder = 42;
  mesh.add(grooves);

  const arrowLength = Math.max(1.2, Math.min(width, height) * 0.72);
  const arrowDirection = new THREE.Vector3(grooveDirection.x, grooveDirection.y, 0);
  const arrow = new THREE.Group();
  arrow.name = `nonseq-${item.id}-groove-direction`;
  const shaftLength = arrowLength * 0.76;
  const headLength = arrowLength - shaftLength;
  const arrowOrigin = arrowDirection.clone().multiplyScalar(-arrowLength * 0.5);
  const arrowZ = depth * 0.5 + Math.max(0.03, depth * 0.008);
  const arrowMaterial = new THREE.MeshBasicMaterial({
    color: 0x0f766e,
    transparent: true,
    opacity: 0.98,
    depthTest: false,
    depthWrite: false,
  });
  const shaft = new THREE.Mesh(
    new THREE.CylinderGeometry(Math.max(0.07, Math.min(width, height) * 0.009), Math.max(0.07, Math.min(width, height) * 0.009), shaftLength, 10),
    arrowMaterial,
  );
  shaft.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), arrowDirection);
  shaft.position.copy(arrowOrigin).addScaledVector(arrowDirection, shaftLength * 0.5);
  shaft.position.z = arrowZ;
  shaft.renderOrder = 43;
  arrow.add(shaft);
  const head = new THREE.Mesh(
    new THREE.ConeGeometry(Math.max(0.18, Math.min(width, height) * 0.032), headLength, 14),
    arrowMaterial.clone(),
  );
  head.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), arrowDirection);
  head.position.copy(arrowOrigin).addScaledVector(arrowDirection, shaftLength + headLength * 0.5);
  head.position.z = arrowZ;
  head.renderOrder = 43;
  arrow.add(head);
  mesh.add(arrow);

  const dominantAxis = Math.abs(grooveDirection.x) > 0.999
    ? 'X'
    : Math.abs(grooveDirection.y) > 0.999
      ? 'Y'
      : 'CUSTOM';
  const label = makeLabelSprite(`GROOVES ${dominantAxis}`, '#0f766e', 22);
  label.name = `nonseq-${item.id}-groove-label`;
  label.position.set(0, height * 0.68, depth * 0.56);
  mesh.add(label);
}

function addComponent(group: THREE.Group, design: CoherentAssemblyDesign, componentId: string): void {
  const item = design.components.find((entry) => entry.id === componentId);
  if (!item) return;
  // Exact sequential surfaces remain owned by the normal renderer.
  if (item.kind === 'sequential-group' || item.kind === 'lens' || item.kind === 'cylindrical-lens') return;
  const transform = resolveComponentTransform(item);
  const width = Math.max(0.01, Number(item.dimensions.widthMm) || 1);
  const height = Math.max(0.01, Number(item.dimensions.heightMm) || 1);
  const depth = Math.max(0.01, Number(item.dimensions.depthMm) || 0.2);
  const isDetector = item.kind === 'detector' || item.kind === 'time-detector';
  const isGrating = item.kind === 'reflection-grating';
  const isTarget = item.kind === 'target';
  const isSource = item.kind === 'source';
  if (isSource) {
    addSourceHousing(group, design, item, transform, width, height, depth);
    return;
  }
  if (item.kind === 'beam-splitter') {
    addBeamSplitterHousing(group, design, item, transform, width, height, depth);
    return;
  }
  const color = isDetector ? 0x16a34a : isGrating ? 0x8b5cf6 : isTarget ? 0xf59e0b : isSource ? 0x0891b2 : 0x64748b;
  const geometry: THREE.BufferGeometry = item.shape === 'cylinder'
    ? new THREE.CylinderGeometry(Math.min(width, height) / 2, Math.min(width, height) / 2, depth, 48)
    : new THREE.BoxGeometry(width, height, depth);
  if (geometry instanceof THREE.CylinderGeometry) geometry.rotateX(Math.PI / 2);
  const material = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: isDetector || isGrating ? 0.46 : 0.2, side: THREE.DoubleSide, depthWrite: false });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = `nonseq-${item.id}`;
  applyComponentTransform(mesh, transform);
  mesh.userData = { type: 'nonSequentialComponent', componentId: item.id, componentKind: item.kind };
  group.add(mesh);
  const edge = new THREE.LineSegments(new THREE.EdgesGeometry(geometry), new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9 }));
  mesh.add(edge);
  if (isGrating) addGratingGrooveOverlay(mesh, design, item, width, height, depth);
}

function addExactSequentialGroups(group: THREE.Group, design: CoherentAssemblyDesign): void {
  for (const sequence of design.surfaceSequences ?? []) {
    // Use the same boundary-row filtering as the exact tracer. The full block
    // expander adds synthetic Object/Image rows; drawing those rows placed the
    // visible lens at a different local Z than the surface where rays bent.
    const rows = sequence.rows;
    if (!rows.length) continue;
    const temporaryScene = new THREE.Scene();
    try {
      drawOpticalSystemSurfaces({
        scene: temporaryScene,
        opticalSystemData: rows,
        showSurfaceOrigins: false,
        showSemidiaRing: true,
        showMirrorBackText: false,
        showDesignIntentLabels: false,
        showPrincipalPointLabels: false,
        showSurfaceNumberLabels: false,
        surfaceMeshSegments: 40,
        toricMeshSegments: 72,
      });
    } catch (error) {
      console.warn(`[PortRouteRender] Could not draw ${sequence.label}:`, error);
      continue;
    }
    const container = new THREE.Group();
    container.name = `port-route-exact-${sequence.id}`;
    container.userData = { type: 'portRoutedExactGroup', sequenceId: sequence.id };
    applyComponentTransform(container, sequence.rootTransform);
    for (const child of [...temporaryScene.children]) container.add(child);
    group.add(container);
  }
}

function setBaseSequentialVisibility(scene: THREE.Scene, visible: boolean): void {
  scene.traverse((child: any) => {
    for (let parent = child; parent; parent = parent.parent) {
      if (parent.name === GROUP_NAME || parent.name === 'coopt-optical-subsystems') return;
    }
    const optical = layoutFeature(child) || child?.userData?.isOpticalElement
      || child?.userData?.isLensSurface
      || child?.userData?.surfaceType === '3DSurface'
      || child?.userData?.isRayLine
      || child?.userData?.type === 'ray';
    if (!optical) return;
    if (!visible) {
      if (child.userData.__cooptPortRoutePreviousVisible === undefined) child.userData.__cooptPortRoutePreviousVisible = child.visible !== false;
      child.visible = false;
    } else if (child.userData.__cooptPortRoutePreviousVisible !== undefined) {
      child.visible = child.userData.__cooptPortRoutePreviousVisible;
      delete child.userData.__cooptPortRoutePreviousVisible;
    }
  });
}

const connectionColor = (tone: 'default' | 'transmit' | 'reflect' | 'detector'): number => {
  if (tone === 'transmit') return 0x2563eb;
  if (tone === 'reflect') return 0xd97706;
  if (tone === 'detector') return 0x16a34a;
  return 0x64748b;
};

function makeLabelSprite(text: string, color: string, screenHeightPx = 32): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.height = 80;
  let context = canvas.getContext('2d');
  if (context) {
    context.font = '600 34px system-ui, -apple-system, Segoe UI, sans-serif';
    canvas.width = Math.ceil(Math.min(238, Math.max(56, context.measureText(text).width + 28)));
    context = canvas.getContext('2d');
  }
  if (context) {
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.font = '600 34px system-ui, -apple-system, Segoe UI, sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillStyle = 'rgba(255,255,255,0.92)';
    context.strokeStyle = 'rgba(148,163,184,0.72)';
    context.lineWidth = 2;
    context.beginPath();
    context.roundRect(1, 10, canvas.width - 2, 60, 17);
    context.fill();
    context.stroke();
    context.fillStyle = color;
    context.fillText(text, canvas.width / 2, canvas.height / 2 + 1);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false, depthWrite: false });
  const sprite = new THREE.Sprite(material);
  // Match the small XYZ orientation labels. Port text stays the same screen
  // size while zooming; only its marker remains world-sized for selection.
  const screenWidthPx = screenHeightPx * canvas.width / canvas.height;
  sprite.userData = { screenWidthPx, screenHeightPx };
  sprite.onBeforeRender = (renderer, _scene, camera) => {
    const viewportHeightPx = Number(renderer.domElement?.clientHeight)
      || Number(renderer.domElement?.height)
      || 1;
    const basePosition = sprite.userData.basePositionMm as THREE.Vector3 | undefined;
    const scaleProbe = basePosition ?? sprite.getWorldPosition(new THREE.Vector3());
    let worldUnitsPerPixel = 1;
    if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
      const ortho = camera as THREE.OrthographicCamera;
      worldUnitsPerPixel = Math.abs(ortho.top - ortho.bottom) / Math.max(1e-12, Math.abs(ortho.zoom || 1)) / viewportHeightPx;
    } else if ((camera as THREE.PerspectiveCamera).isPerspectiveCamera) {
      const perspective = camera as THREE.PerspectiveCamera;
      const cameraSpacePosition = scaleProbe.clone().applyMatrix4(camera.matrixWorldInverse);
      const distance = Math.max(1e-12, Math.abs(cameraSpacePosition.z));
      worldUnitsPerPixel = 2 * distance * Math.tan(THREE.MathUtils.degToRad(perspective.fov || 50) * 0.5) / viewportHeightPx;
    }
    if (basePosition) {
      const cameraRight = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
      const cameraUp = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
      sprite.position.copy(basePosition)
        .addScaledVector(cameraRight, Number(sprite.userData.screenOffsetXPx ?? 0) * worldUnitsPerPixel)
        .addScaledVector(cameraUp, Number(sprite.userData.screenOffsetYPx ?? 0) * worldUnitsPerPixel);
    }
    sprite.scale.set(screenWidthPx * worldUnitsPerPixel, screenHeightPx * worldUnitsPerPixel, 1);
  };
  sprite.renderOrder = 62;
  return sprite;
}

function overlayScale(design: CoherentAssemblyDesign): number {
  const positions = design.components.map((component) => resolveComponentTransform(component).positionMm);
  if (positions.length < 2) return 20;
  const xs = positions.map((position) => position.x);
  const ys = positions.map((position) => position.y);
  const zs = positions.map((position) => position.z);
  return Math.max(
    20,
    Math.max(...xs) - Math.min(...xs),
    Math.max(...ys) - Math.min(...ys),
    Math.max(...zs) - Math.min(...zs),
  );
}

function addConnectionOverlay(group: THREE.Group, design: CoherentAssemblyDesign, selectedConnectionId?: string | null, selectedRouteId?: string | null, showLabels = false): void {
  const model = buildCoherentRenderConnectionOverlay(design);
  const selectedRoute = (design.portRoutes ?? []).find((route) => route.id === selectedRouteId);
  const routeSteps = new Map<string, Array<{ number: number; direction: 'forward' | 'reverse' }>>();
  selectedRoute?.steps.forEach((step, index) => {
    const entries = routeSteps.get(step.connectionId) ?? [];
    entries.push({ number: index + 1, direction: step.direction });
    routeSteps.set(step.connectionId, entries);
  });
  const span = overlayScale(design);
  // Port symbols are navigation controls, not physical geometry. Keep them
  // deliberately larger than a ray so connections remain legible after Fit.
  const markerRadius = Math.max(0.65, Math.min(3.2, span * 0.009));
  const connectionGroup = new THREE.Group();
  connectionGroup.name = CONNECTION_GROUP_NAME;
  connectionGroup.userData = { type: 'designConnectionGroup', pointerThresholdMm: markerRadius * 3.5 };
  const portTone = new Map<string, number>();
  const selectedConnectionPorts = new Set<string>();

  for (const connection of model.connections) {
    const selectedSteps = routeSteps.get(connection.id) ?? [];
    const selectedByRoute = selectedSteps.length > 0;
    const color = selectedByRoute
      ? (selectedSteps.some((step) => step.direction === 'reverse') ? 0xdb2777 : 0x0284c7)
      : connectionColor(connection.tone);
    portTone.set(`${connection.fromComponentId}:${connection.fromPortId}`, color);
    portTone.set(`${connection.toComponentId}:${connection.toPortId}`, color);
    if (connection.id === selectedConnectionId) {
      selectedConnectionPorts.add(`${connection.fromComponentId}:${connection.fromPortId}`);
      selectedConnectionPorts.add(`${connection.toComponentId}:${connection.toPortId}`);
    }
    const start = new THREE.Vector3(connection.startMm.x, connection.startMm.y, connection.startMm.z);
    const end = new THREE.Vector3(connection.endMm.x, connection.endMm.y, connection.endMm.z);
    const delta = end.clone().sub(start);
    const length = delta.length();
    if (length <= 1e-8) {
      if (selectedByRoute && showLabels) {
        const passLabel = makeLabelSprite(
          selectedSteps.map((step) => `${step.number}${step.direction === 'reverse' ? 'R' : 'F'}`).join(' · '),
          selectedSteps.some((step) => step.direction === 'reverse') ? '#be185d' : '#0369a1',
        );
        passLabel.position.copy(start);
        passLabel.userData = {
          ...passLabel.userData,
          type: 'opticalRoutePassLabel',
          routeId: selectedRouteId,
          connectionId: connection.id,
          basePositionMm: start.clone(),
          screenOffsetXPx: 0,
          screenOffsetYPx: -22,
        };
        connectionGroup.add(passLabel);
      }
      continue;
    }
    const selected = selectedConnectionId === connection.id || selectedByRoute;
    const material = new THREE.LineDashedMaterial({
      color,
      dashSize: Math.max(markerRadius * 2.8, Math.min(7, length * 0.1)),
      gapSize: Math.max(markerRadius * 1.35, Math.min(3.5, length * 0.04)),
      transparent: true,
      opacity: selected ? 1 : (selectedRoute ? 0.28 : 0.82),
      depthTest: false,
      depthWrite: false,
    });
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([start, end]), material);
    line.computeLineDistances();
    line.renderOrder = 58;
    line.userData = {
      type: 'designConnectionOverlay',
      connectionId: connection.id,
      fromComponentId: connection.fromComponentId,
      toComponentId: connection.toComponentId,
      baseOpacity: selected ? 1 : (selectedRoute ? 0.28 : 0.82),
      tooltip: `${connection.fromComponentLabel} ${connection.fromPortLabel} → ${connection.toComponentLabel} ${connection.toPortLabel} · ${connection.distanceMm.toFixed(2)} mm · ${connection.pathId}`,
    };
    connectionGroup.add(line);

    const direction = delta.clone().normalize();
    const arrowLength = Math.max(markerRadius * 3.2, Math.min(8, length * 0.16));
    const arrow = new THREE.Mesh(
      new THREE.ConeGeometry(markerRadius * 1.35, arrowLength, 18),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: selected ? 1 : 0.82, depthTest: false, depthWrite: false }),
    );
    arrow.position.copy(start).lerp(end, 0.7);
    arrow.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction);
    arrow.renderOrder = 59;
    arrow.userData = { ...line.userData, baseOpacity: 0.82 };
    connectionGroup.add(arrow);
    if (selectedByRoute && showLabels) {
      const passLabel = makeLabelSprite(
        selectedSteps.map((step) => `${step.number}${step.direction === 'reverse' ? 'R' : 'F'}`).join(' · '),
        selectedSteps.some((step) => step.direction === 'reverse') ? '#be185d' : '#0369a1',
      );
      passLabel.position.copy(start).lerp(end, 0.45);
      passLabel.userData = {
        ...passLabel.userData,
        type: 'opticalRoutePassLabel',
        routeId: selectedRouteId,
        connectionId: connection.id,
        basePositionMm: passLabel.position.clone(),
        screenOffsetXPx: 0,
        screenOffsetYPx: -22,
      };
      connectionGroup.add(passLabel);
    }
  }

  for (const port of model.ports) {
    const color = port.connected ? (portTone.get(port.id) ?? 0x475569) : 0xdc2626;
    const marker = new THREE.Mesh(
      new THREE.SphereGeometry(markerRadius, 18, 12),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: port.connected ? 0.9 : 1, depthTest: false, depthWrite: false }),
    );
    marker.position.set(port.positionMm.x, port.positionMm.y, port.positionMm.z);
    marker.renderOrder = 60;
    marker.userData = {
      type: 'designPortOverlay',
      componentId: port.componentId,
      portId: port.portId,
      baseOpacity: port.connected ? 0.9 : 1,
      tooltip: `${port.componentLabel} · ${port.label}${port.connected ? '' : ' · Unconnected'}`,
    };
    connectionGroup.add(marker);

    // Connected port names are available as hover tooltips. Showing every
    // FRONT/BACK/IN/OUT label at once makes a routed assembly unreadable,
    // especially where a physical component and a Sequential Group meet.
    // All persistent annotations obey Render > Options > Labels, including
    // unconnected Front/Back ports on an ordinary sequential lens design.
    // With Labels enabled, retain the selected/unconnected-port policy.
    if (!showLabels || (port.connected && !selectedConnectionPorts.has(port.id))) continue;
    const label = makeLabelSprite(port.label, port.connected ? '#334155' : '#b91c1c');
    const inputSide = ['in', 'input', 'common', 'detect'].includes(String(port.portId).toLowerCase());
    const labelHalfWidthPx = Number(label.userData.screenWidthPx ?? 24) * 0.5;
    label.position.copy(marker.position);
    label.userData = {
      ...label.userData,
      ...marker.userData,
      type: 'designPortLabel',
      basePositionMm: marker.position.clone(),
      // Put the label beside the marker, leaving the marker itself fully
      // visible. Co-located sequential IN and source OUT labels naturally
      // separate to opposite sides of the same launch point.
      screenOffsetXPx: (inputSide ? -1 : 1) * (labelHalfWidthPx + 10),
      screenOffsetYPx: 0,
    };
    connectionGroup.add(label);
  }
  group.add(connectionGroup);
}

export function hasIndependentLayout(config = readActiveConfiguration()): boolean {
  const groups = opticalSubsystems(config);
  return groups.length > 0 && (config?.subsystemRouting === 'explicit' ||
    groups.some(group => group.source === 'route' || group.id !== 'sequential'));
}

function fitCameraToAssembly(group: THREE.Group): void {
  const parts = group.children.filter((child) =>
    child.userData.type === 'nonSequentialComponent' || child.userData.type === 'portRoutedExactGroup' || child.userData.type === 'opticalSubsystem');
  fitLayoutObjects(group, parts.length ? parts : group.children.filter(child => child.userData.type === 'nonSequentialRay'));
}

// The section buttons select an orientation. The viewport, visible layers,
// rays and margins define one fit for buttons, double-clicks and redraws.
export function fitVisibleLayout(section?: SectionAxis, surfaceIndex0?: number): void {
  const w = window as any;
  const scene: THREE.Scene = w.scene ?? w.getScene?.();
  const camera: THREE.Camera = w.camera ?? w.getCamera?.();
  if (!scene || !camera) return;
  fitVisibleCamera(scene, section, surfaceIndex0);
  (w.renderer ?? w.getRenderer?.())?.render(scene, camera);
}

export function fitVisibleCamera(scene: THREE.Scene, section?: SectionAxis, surfaceIndex0?: number): void {
  const w = window as any;
  const camera: THREE.Camera = w.camera ?? w.getCamera?.();
  if (!camera) return;
  const objects: THREE.Object3D[] = [];
  scene.traverseVisible(child => {
    if (!child.layers.test(camera.layers) || child.type.endsWith('Helper') || child.type === 'Sprite') return;
    if (surfaceIndex0 !== undefined) {
      // Profiles carry one-based renderer indices. Meshes carry the LDE row.
      const d = child.userData;
      const matches = (d.type === 'surfaceProfile' && d.surfaceIndex === surfaceIndex0 + 1) ||
        (d.type === 'lensSurface' && d.surfaceIndex0 === surfaceIndex0);
      if (!matches) return;
    }
    if ((child as THREE.Mesh).geometry?.getAttribute('position')) objects.push(child);
  });
  fitLayoutObjects(scene, objects, section, surfaceIndex0 === undefined ? 1 : 1.2);
}

function fitOrthoFrame(camera: THREE.OrthographicCamera, size: THREE.Vector3, aspect: number) {
  const height = Math.max(size.y, size.x / aspect, 1e-6) * 1.12;
  camera.left = -height * aspect / 2;
  camera.right = height * aspect / 2;
  camera.top = height / 2;
  camera.bottom = -height / 2;
  camera.updateProjectionMatrix();
}

// Keep fitted views framed across MDI resizes until the user pans, zooms or
// rotates the camera. Resizing needs neither a scene walk nor a new trace.
const fittedViews = new WeakMap<THREE.OrthographicCamera, {
  axis?: SectionAxis; target: THREE.Vector3; size: THREE.Vector3; rotation: THREE.Quaternion;
}>();
export function resizeFittedView(camera: THREE.OrthographicCamera, target: THREE.Vector3 | undefined,
                                    axis: SectionAxis | undefined, aspect: number): boolean {
  const fit = fittedViews.get(camera);
  if (!fit || fit.axis !== axis || camera.zoom !== 1 || !target ||
      fit.target.distanceToSquared(target) > 1e-12 ||
      1 - Math.abs(camera.quaternion.dot(fit.rotation)) > 1e-10) return false;
  fitOrthoFrame(camera, fit.size, aspect);
  return true;
}

function fitLayoutObjects(group: THREE.Object3D, fitObjects: THREE.Object3D[], section?: SectionAxis, margin = 1): void {
  const camera = (window as any).camera ?? (typeof (window as any).getCamera === 'function' ? (window as any).getCamera() : null);
  const controls = (window as any).controls ?? (typeof (window as any).getControls === 'function' ? (window as any).getControls() : null);
  const renderer = (window as any).renderer ?? (typeof (window as any).getRenderer === 'function' ? (window as any).getRenderer() : null);
  if (!camera || !controls || !renderer) return;
  group.updateWorldMatrix(true, true);
  const box = new THREE.Box3();
  for (const object of fitObjects) box.expandByObject(object);
  if (box.isEmpty()) return;
  const center = box.getCenter(new THREE.Vector3());
  const diagonal = Math.max(10, box.getSize(new THREE.Vector3()).length());
  const distance = Math.max(diagonal * 1.6, Number(camera.position?.distanceTo?.(controls.target)) || 0);
  // Fit the assembly without changing the view selected by the Render
  // window. The previous hard-coded +Y view overwrote 3D and Y-Z immediately
  // after their base redraw completed, making every button look like X-Z.
  const viewFromTarget = new THREE.Vector3().subVectors(camera.position, controls.target);
  if (section) {
    // X-Z looks from +Y with X up. Y-Z looks from -X with Y up.
    // Set the up vector before lookAt. Both views place +Z to the right.
    if (section === 'XZ') {
      camera.up.set(1, 0, 0);
      viewFromTarget.set(0, 1, 0);
    } else {
      camera.up.set(0, 1, 0);
      viewFromTarget.set(-1, 0, 0);
    }
  }
  if (viewFromTarget.lengthSq() < 1e-12) viewFromTarget.set(0, 1, 0);
  viewFromTarget.normalize();
  camera.position.copy(center).addScaledVector(viewFromTarget, distance);
  controls.target.copy(center);
  camera.lookAt(center);
  controls.update?.();
  camera.updateMatrixWorld?.(true);
  if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
    const ortho = camera as THREE.OrthographicCamera;
    const bounds = new THREE.Box3();
    const toView = new THREE.Matrix4();
    const corner = new THREE.Vector3();
    for (const part of fitObjects) part.traverseVisible((object) => {
      const geometry = (object as THREE.Mesh).geometry;
      if (!geometry?.getAttribute('position')) return;
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      const local = geometry.boundingBox;
      if (!local || local.isEmpty()) return;
      toView.multiplyMatrices(ortho.matrixWorldInverse, object.matrixWorld);
      for (const x of [local.min.x, local.max.x]) {
        for (const y of [local.min.y, local.max.y]) {
          for (const z of [local.min.z, local.max.z]) {
            bounds.expandByPoint(corner.set(x, y, z).applyMatrix4(toView));
          }
        }
      }
    });
    if (bounds.isEmpty()) return;
    const size = bounds.getSize(new THREE.Vector3()).multiplyScalar(margin);
    const viewport = layoutViewportSize(renderer);
    const aspect = Math.max(1, viewport.x) / Math.max(1, viewport.y);
    const offset = bounds.getCenter(new THREE.Vector3()).setZ(0).applyQuaternion(ortho.quaternion);
    ortho.position.add(offset);
    controls.target.add(offset);
    ortho.zoom = 1;
    ortho.far = Math.max(ortho.far, 2 * distance);
    fitOrthoFrame(ortho, size, aspect);
    const axis = section ?? group.userData.renderSectionAxis;
    fittedViews.set(ortho, {axis, size, target: controls.target.clone(), rotation: ortho.quaternion.clone()});
  }
  controls.update?.();
}

export function drawNonSequentialOverlay(scene: THREE.Scene, payload: OverlayPayload, options: OverlayDrawOptions = {}): void {
  const previous = scene.getObjectByName(GROUP_NAME);
  if (previous) { scene.remove(previous); disposeObject(previous); }
  const group = new THREE.Group();
  group.name = GROUP_NAME;
  group.userData = { type: 'nonSequentialAssembly', revision: payload.revision, independentOpticalLayout: true };
  const enabledRoutes = (payload.design.portRoutes ?? []).filter((route) => route.enabled !== false);
  const effectiveSelectedRouteId = enabledRoutes.some((route) => route.id === options.selectedRouteId)
    ? options.selectedRouteId
    : enabledRoutes.length === 1 ? enabledRoutes[0].id : null;
  const portRouted = enabledRoutes.length > 0;
  const hasRoutedRaySegments = portRouted && (payload.result?.segments.length ?? 0) > 0;
  // Do not blank Render while a Port trace is pending, failed, or produced no
  // usable segments.  Replace the legacy rays only after routed rays exist.
  setBaseSequentialVisibility(scene, !hasRoutedRaySegments);
  if (portRouted) addExactSequentialGroups(group, payload.design);
  const scheme=readPalette('layout');
  const slots=new Map<number,number>();
  for (const segment of payload.result?.segments ?? []) {
    const geometry = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(segment.startMm.x, segment.startMm.y, segment.startMm.z),
      new THREE.Vector3(segment.endMm.x, segment.endMm.y, segment.endMm.z),
    ]);
    const opacity = Math.max(0.12, Math.min(1, Math.sqrt(segment.powerW / Math.max(payload.result?.energy.emittedPowerW ?? 0, 1e-30))));
    if (!slots.has(segment.wavelengthNm)) slots.set(segment.wavelengthNm,slots.size);
    const slot=slots.get(segment.wavelengthNm)!;
    const original=wavelengthColor(segment.wavelengthNm);
    const um=segment.wavelengthNm/1000;
    const line = new THREE.Line(geometry, new THREE.LineBasicMaterial({
      color: displayColour(scheme,slot,um) ?? original, transparent:true, opacity,
    }));
    line.userData = { type: 'nonSequentialRay', rayId: segment.rayId, history: segment.history,
      opticalPalette: {slot,um,original} };
    group.add(line);
  }
  for (const item of payload.design.components) addComponent(group, payload.design, item.id);
  if (options.showConnections === true) addConnectionOverlay(group, payload.design, options.selectedConnectionId, effectiveSelectedRouteId, options.showLabels === true);
  const sectionAxis=scene.userData.renderSectionAxis as SectionAxis|undefined;
  if(sectionAxis) restrictOpticalGroupToSection(group,sectionAxis,scene.userData.projectSectionRays !== false);
  scene.add(group);
  const renderer = (window as any).renderer ?? (typeof (window as any).getRenderer === 'function' ? (window as any).getRenderer() : null);
  const camera = (window as any).camera ?? (typeof (window as any).getCamera === 'function' ? (window as any).getCamera() : null);
  if (options.fitAssembly) fitCameraToAssembly(group);
  try { renderer?.render?.(scene, camera); } catch (_) {}
}

export function hasRenderableNonSequentialContent(design: CoherentAssemblyDesign): boolean {
  const components = Array.isArray(design?.components) ? design.components : [];
  const sourceIds = new Set(
    (Array.isArray(design?.sources) && design.sources.length > 0 ? design.sources : [design?.source])
      .map((source) => String(source?.componentId ?? source?.id ?? ''))
      .filter(Boolean),
  );
  const hasPhysicalSource = components.some((item) => item.kind === 'source' && sourceIds.has(String(item.id)));
  const hasTraceableSurface = components.some((item) => {
    if (item.kind === 'source' || item.kind === 'sequential-group') return false;
    if ((item.kind === 'lens' || item.kind === 'cylindrical-lens') && (
      item.metadata?.source === 'design-intent' || item.metadata?.source === 'surface-prescription'
    )) return false;
    return true;
  });
  return hasPhysicalSource && hasTraceableSurface;
}
function activeScene(): THREE.Scene | null {
  const scene = (window as any).scene ?? (typeof (window as any).getScene === 'function' ? (window as any).getScene() : null);
  return scene?.isScene ? scene as THREE.Scene : null;
}

function publishPortRoutedRenderStatus(detail: PortRoutedRenderStatusDetail): void {
  try { window.dispatchEvent(new CustomEvent(PORT_ROUTED_RENDER_STATUS_EVENT, { detail })); } catch (_) {}
  try {
    const hostWindow = window.parent && window.parent !== window ? window.parent : null;
    hostWindow?.dispatchEvent(new CustomEvent(PORT_ROUTED_RENDER_STATUS_EVENT, { detail }));
  } catch (_) {}
}

function clearNonSequentialOverlay(): void {
  const scene = activeScene();
  if (!scene) return;
  const previous = scene.getObjectByName(GROUP_NAME);
  setBaseSequentialVisibility(scene, true);
  if (!previous) return;
  scene.remove(previous);
  disposeObject(previous);
  const renderer = (window as any).renderer ?? (typeof (window as any).getRenderer === 'function' ? (window as any).getRenderer() : null);
  const camera = (window as any).camera ?? (typeof (window as any).getCamera === 'function' ? (window as any).getCamera() : null);
  try { renderer?.render?.(scene, camera); } catch (_) {}
}

export function installNonSequentialRenderOverlay(): () => void {
  const runtimeWindow = window as any;
  // Vite Fast Refresh can replace this module while the Render iframe stays
  // alive. Ensure an older overlay cannot keep tracing a stale Config and
  // overwrite the current three-route result with duplicate/obsolete routes.
  try { runtimeWindow.__cooptDisposeNonSequentialRenderOverlay?.(); } catch (_) {}
  let disposed = false;
  let latestPayload: OverlayPayload | null = null;
  let drawTimer: number | null = null;
  let traceTimer: number | null = null;
  let traceToken = 0;
  let visibility = readLayoutVisibility();
  let showConnections = (() => {
    try { return localStorage.getItem(RENDER_CONNECTIONS_STORAGE_KEY) === 'true'; } catch (_) { return false; }
  })();
  let selectedConnectionId: string | null = null;
  let selectedRouteId: string | null = (() => {
    try { return localStorage.getItem(RENDER_SELECTED_ROUTE_STORAGE_KEY); } catch (_) { return null; }
  })();
  let opticalRenderRayCount = (() => {
    try { return normalizeRenderRayCount(localStorage.getItem(RENDER_OPTICAL_RAY_COUNT_STORAGE_KEY)); } catch (_) { return 9; }
  })();
  let renderRayLaunchPattern: RenderRayLaunchPattern = (() => {
    try { return normalizeRenderRayLaunchPattern(localStorage.getItem(RENDER_RAY_LAUNCH_PATTERN_STORAGE_KEY)); } catch (_) { return 'circle'; }
  })();
  let hoveredConnectionId: string | null = null;
  let subsystemSignature = '';
  let drawnConfig: ReturnType<typeof readActiveConfiguration> = null;
  let drawnTopology = '';
  let raySignature = '';
  let lastAssemblyFitKey: string | null = null;
  let lastRoutedFitKey: string | null = null;
  let boundCanvas: HTMLCanvasElement | null = null;
  let tooltip: HTMLDivElement | null = null;

  const renderScene = () => {
    const scene = activeScene();
    const renderer = (window as any).renderer ?? (typeof (window as any).getRenderer === 'function' ? (window as any).getRenderer() : null);
    const camera = (window as any).camera ?? (typeof (window as any).getCamera === 'function' ? (window as any).getCamera() : null);
    try { renderer?.render?.(scene, camera); } catch (_) {}
  };

  const updateSelectionStyles = () => {
    const connectionGroup = activeScene()?.getObjectByName(CONNECTION_GROUP_NAME);
    if (!connectionGroup) return;
    connectionGroup.traverse((object: any) => {
      const connectionId = String(object?.userData?.connectionId ?? '');
      if (!connectionId || !object.material) return;
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      const active = connectionId === hoveredConnectionId || connectionId === selectedConnectionId;
      const dimmed = !!selectedConnectionId && connectionId !== selectedConnectionId;
      materials.forEach((material: any) => {
        material.opacity = active ? 1 : dimmed ? Math.min(0.3, Number(object.userData.baseOpacity ?? 0.64)) : Number(object.userData.baseOpacity ?? 0.64);
        material.needsUpdate = true;
      });
    });
    renderScene();
  };

  const hideTooltip = () => {
    if (tooltip) tooltip.style.display = 'none';
  };

  const hitAt = (event: PointerEvent): THREE.Intersection | null => {
    if (!boundCanvas || !showConnections) return null;
    const scene = activeScene();
    const camera = (window as any).camera ?? (typeof (window as any).getCamera === 'function' ? (window as any).getCamera() : null);
    const group = scene?.getObjectByName(CONNECTION_GROUP_NAME);
    if (!group || !camera) return null;
    const rect = boundCanvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const pointer = new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
    const raycaster = new THREE.Raycaster();
    raycaster.params.Line = { threshold: Number(group.userData.pointerThresholdMm ?? 1) };
    raycaster.setFromCamera(pointer, camera);
    return raycaster.intersectObject(group, true).find((intersection) => {
      const type = String(intersection.object?.userData?.type ?? '');
      return type === 'designConnectionOverlay' || type === 'designPortOverlay' || type === 'designPortLabel';
    }) ?? null;
  };

  const handlePointerMove = (event: PointerEvent) => {
    const hit = hitAt(event);
    const userData = hit?.object?.userData;
    const nextHovered = userData?.connectionId ? String(userData.connectionId) : null;
    if (nextHovered !== hoveredConnectionId) {
      hoveredConnectionId = nextHovered;
      updateSelectionStyles();
    }
    if (!boundCanvas) return;
    boundCanvas.style.cursor = hit ? 'pointer' : '';
    if (!hit || !userData?.tooltip) { hideTooltip(); return; }
    if (!tooltip) {
      tooltip = document.createElement('div');
      tooltip.className = 'render-connection-tooltip';
      Object.assign(tooltip.style, {
        position: 'fixed', zIndex: '100000', pointerEvents: 'none', maxWidth: '360px',
        padding: '6px 9px', borderRadius: '6px', border: '1px solid rgba(148,163,184,.65)',
        background: 'rgba(255,255,255,.96)', color: '#172033', boxShadow: '0 6px 18px rgba(15,23,42,.16)',
        font: '12px/1.35 system-ui, -apple-system, Segoe UI, sans-serif', whiteSpace: 'nowrap',
      });
      document.body.appendChild(tooltip);
    }
    tooltip.textContent = String(userData.tooltip);
    tooltip.style.left = `${event.clientX + 14}px`;
    tooltip.style.top = `${event.clientY + 14}px`;
    tooltip.style.display = 'block';
  };

  const handlePointerLeave = () => {
    hoveredConnectionId = null;
    if (boundCanvas) boundCanvas.style.cursor = '';
    hideTooltip();
    updateSelectionStyles();
  };

  const handleClick = (event: MouseEvent) => {
    const hit = hitAt(event as PointerEvent);
    const userData = hit?.object?.userData;
    if (!userData?.connectionId) return;
    selectedConnectionId = String(userData.connectionId);
    updateSelectionStyles();
    const detail = {
      connectionId: selectedConnectionId,
      fromComponentId: userData.fromComponentId,
      toComponentId: userData.toComponentId,
    };
    const hostWindow = (() => {
      try { return window.parent && window.parent !== window ? window.parent : window; } catch (_) { return window; }
    })();
    try { (hostWindow as any).__cooptOpenDesignConnection?.(detail); } catch (_) {}
    window.dispatchEvent(new CustomEvent(DESIGN_CONNECTION_SELECTED_EVENT, { detail }));
    if (hostWindow !== window) {
      try { hostWindow.dispatchEvent(new CustomEvent(DESIGN_CONNECTION_SELECTED_EVENT, { detail })); } catch (_) {}
    }
  };

  const bindInteraction = () => {
    const renderer = (window as any).renderer ?? (typeof (window as any).getRenderer === 'function' ? (window as any).getRenderer() : null);
    const canvas = renderer?.domElement instanceof HTMLCanvasElement ? renderer.domElement : null;
    if (canvas === boundCanvas) return;
    if (boundCanvas) {
      boundCanvas.removeEventListener('pointermove', handlePointerMove);
      boundCanvas.removeEventListener('pointerleave', handlePointerLeave);
      boundCanvas.removeEventListener('click', handleClick);
    }
    boundCanvas = canvas;
    if (boundCanvas) {
      boundCanvas.addEventListener('pointermove', handlePointerMove);
      boundCanvas.addEventListener('pointerleave', handlePointerLeave);
      boundCanvas.addEventListener('click', handleClick);
    }
  };

  const scheduleDraw = (attempt = 0) => {
    if (disposed) return;
    if (drawTimer !== null) window.clearTimeout(drawTimer);
    drawTimer = window.setTimeout(() => {
      drawTimer = null;

      const scene = activeScene();
      if (!scene) {
        if (attempt < 80) scheduleDraw(attempt + 1);
        return;
      }
      let config = readActiveConfiguration();
      let groups = opticalSubsystems(config);
      const ownsLayout = hasIndependentLayout(config);
      const key = ownsLayout ? drawingTopology(config,groups) : '';
      let live = true;
      try { live = localStorage.getItem('coopt.render.designIntentLiveSync') !== 'false'; } catch {}
      if (ownsLayout && !live && drawnConfig && drawnTopology === key) {
        config = drawnConfig;
        groups = opticalSubsystems(config);
      } else {
        drawnConfig = ownsLayout ? config : null;
        drawnTopology = key;
      }
      const previous = scene.getObjectByName('coopt-optical-subsystems');
      if (!ownsLayout && !previous && !latestPayload && !scene.getObjectByName(GROUP_NAME)) {
        if (applyLayoutVisibility(scene, visibility)) renderScene();
        return;
      }
      if (scene.userData.renderCompareActive) {
        if (previous) { previous.removeFromParent(); disposeObject(previous); }
        clearNonSequentialOverlay();
        lastAssemblyFitKey = null;
        applyLayoutVisibility(scene, visibility);
        renderScene();
        return;
      }
      const sectionAxis=scene.userData.renderSectionAxis as SectionAxis|undefined;
      const projectRays = !!sectionAxis && scene.userData.projectSectionRays !== false;
      // A sequential section (including its stop) comes entirely from the
      // rows drawn in this frame. Rebuilding a second assembly here would
      // mix an older, persisted stop with the accepted optimizer geometry.
      const needsAssembly = ownsLayout;
      const options = drawingOptions(sectionAxis);
      const geometryKey = needsAssembly ? JSON.stringify([projectRays, config?.id, groups,
        config?.subsystemConnections, config?.interferometerPrescription?.design, sectionAxis]) : '';
      const signature = needsAssembly ? JSON.stringify([geometryKey, options, showConnections]) : '';
      const connectedRays = needsAssembly && !(latestPayload && hasRenderableNonSequentialContent(latestPayload.design));
      const nextRays = connectedRays ? JSON.stringify([geometryKey,layoutRayInputs(config),
        opticalRenderRayCount,renderRayLaunchPattern]) : '';
      // A new display option changes the meshes only. Keep the actual trace
      // when the prescription, field, aperture sampling and view are unchanged.
      let retained: THREE.Object3D | undefined;
      if (previous && (signature !== subsystemSignature || !needsAssembly)) {
        if (nextRays && nextRays === raySignature) {
          retained = previous.getObjectByName('coopt-subsystem-rays');
          retained?.removeFromParent();
        }
        scene.remove(previous);
        disposeObject(previous);
      }
      const layout = needsAssembly ? (scene.getObjectByName('coopt-optical-subsystems')
        ?? buildSubsystemLayout(config, groups, showConnections, options)) as THREE.Group : null;
      if (layout && retained) layout.add(retained);
      // A connected system finishes in this deferred draw, after the empty
      // sequential render has closed its receipt. Observe only traced rays.
      const deferredTrace = connectedRays && !currentExecution() &&
        (nextRays!==raySignature || (previous!==layout && !retained) ||
          (executionSnapshot().operation==='render' && executionSnapshot().steps.length===0));
      if(nextRays!==raySignature || connectedRays && previous!==layout && !retained){
        raySignature=nextRays;
        const old=layout?.getObjectByName('coopt-subsystem-rays');
        if(old){old.removeFromParent();disposeObject(old);}
        let status=null;
        if(connectedRays){
          try{
            const rays=buildSubsystemRays(config,groups,{count:opticalRenderRayCount,pattern:renderRayLaunchPattern});
            layout.add(rays);status={wavelengthNm:rays.userData.wavelengthNm};
            if (deferredTrace && rays.userData.launched>0) {
              const result=beginExecution('render');
              result.add({stage:'Ray tracing',engine:'javascript'});
              result.finish();
            }
          }catch(error){
            if (deferredTrace) { const result=beginExecution('render'); result.mark('failed'); result.finish(); }
            status={error:error instanceof Error?error.message:String(error)};
          }
        }
        window.dispatchEvent(new CustomEvent(SUBSYSTEM_RAY_STATUS_EVENT,{detail:status}));
      } else if (deferredTrace && layout?.getObjectByName('coopt-subsystem-rays')?.userData.launched>0) {
        const result=beginExecution('render');
        result.reuse('Ray tracing');
        result.finish();
      }
      if (!needsAssembly) { subsystemSignature = ''; lastAssemblyFitKey = null; }
      if (!latestPayload) clearNonSequentialOverlay();
      const fitLayout = !!layout && (!lastAssemblyFitKey || lastAssemblyFitKey !== geometryKey);
      if (layout) {
        if(sectionAxis && (previous!==layout || nextRays!==layout.userData.sectionRaySignature)){
          restrictOpticalGroupToSection(layout,sectionAxis,projectRays);
          layout.userData.sectionRaySignature=nextRays;
        }
        layout.userData.sectionAxis=sectionAxis;
        layout.visible=true;
        if (!layout.parent) scene.add(layout);
        if (fitLayout && !sectionAxis && !latestPayload) fitCameraToAssembly(layout);
        subsystemSignature = signature;
        lastAssemblyFitKey = geometryKey;
        if (ownsLayout) {
          setBaseSequentialVisibility(scene, false);
          // Imported routes already contain the original sequential prescription.
          // Keep the assigned world poses as the only visible copy.
          for (const child of scene.children) {
            if (child.userData.type === 'renderWindowDirectFill') child.visible = false;
          }
        }
      }
      applyLayoutVisibility(scene, visibility);
      // An independent assembly can be the only prescription. Fit its
      // *visible* section after replacing the temporary sequential drawing.
      if (sectionAxis && fitLayout && !latestPayload) fitVisibleCamera(scene, sectionAxis);
      if (layout || !latestPayload) renderScene();
      if (layout && previous!==layout) window.dispatchEvent(new Event('coopt:layout-geometry-ready'));
      if (!latestPayload) return;
      // Port-routed Render hides the legacy sequential chain, so its first
      // completed trace owns framing for the whole physical assembly.
      const fitKey = latestPayload.result
        ? `${sectionAxis??'3D'}|${latestPayload.revision}|${latestPayload.design.components.map((component) => {
            const transform = resolveComponentTransform(component);
            return `${component.id}:${transform.positionMm.x},${transform.positionMm.y},${transform.positionMm.z}:${transform.rotationDeg.x},${transform.rotationDeg.y},${transform.rotationDeg.z}`;
          }).join('|')}`
        : null;
      drawNonSequentialOverlay(scene, latestPayload, {
        showConnections,
        // Read on every redraw so Labels changes, view switches and late trace
        // results all use the current preference. Missing storage means off.
        showLabels: (() => {
          try { return localStorage.getItem('coopt.render.showDesignIntentLabels') === 'true'; } catch (_) { return false; }
        })(),
        selectedConnectionId,
        selectedRouteId,
      });
      // A routed trace may finish after the component layout. Give its
      // first complete ray set the same framing as a manual Fit all.
      const fitRoutedView = fitLayout || (!!fitKey && fitKey !== lastRoutedFitKey);
      if (fitKey) lastRoutedFitKey = fitKey;
      if (layout && ownsLayout) setBaseSequentialVisibility(scene, false);
      applyLayoutVisibility(scene, visibility);
      if (fitRoutedView) fitVisibleCamera(scene, sectionAxis);
      renderScene();
      window.dispatchEvent(new Event('coopt:layout-geometry-ready'));
      const enabledRoutes = (latestPayload.design.portRoutes ?? []).filter((route) => route.enabled !== false);
      const drawableRayCount = latestPayload.result
        ? new Set(latestPayload.result.segments.map((segment) => segment.rayId)).size
        : 0;
      publishPortRoutedRenderStatus({
        active: enabledRoutes.length > 0,
        state: latestPayload.result ? 'ready' : 'tracing',
        rayCount: drawableRayCount,
        routeCount: enabledRoutes.length,
      });
      bindInteraction();
    }, attempt === 0 ? 0 : 75);
  };

  // A plain sequential prescription is already drawn by the base renderer.
  // An empty group would trigger another full WebGL pass on every sync.
  const needsOverlay = (design: CoherentAssemblyDesign) =>
    !!design.connections?.length || !!design.portRoutes?.some(route => route.enabled !== false)
    || design.components?.some(component => component.kind !== 'sequential-group');

  const deliver = (payload: OverlayPayload) => {
    if (!payload?.design) return;
    if (selectedConnectionId && !payload.design.connections.some((connection) => connection.id === selectedConnectionId)) {
      selectedConnectionId = null;
    }
    if (!needsOverlay(payload.design) && !payload.result?.segments?.length) {
      latestPayload = null;
      lastRoutedFitKey = null;
      publishPortRoutedRenderStatus({ active: false, state: 'idle', rayCount: 0, routeCount: 0 });
      scheduleDraw();
      return;
    }
    latestPayload = payload;
    scheduleDraw();
  };

  const scheduleTrace = (snapshot: ActiveCoherentDesignSnapshot, delayMs = 40) => {
    traceToken += 1;
    const token = traceToken;
    if (traceTimer !== null) window.clearTimeout(traceTimer);
    if (selectedConnectionId && !snapshot.design.connections.some((connection) => connection.id === selectedConnectionId)) {
      selectedConnectionId = null;
    }
    // Draw the intended connections immediately. A subsequent physical trace
    // adds solid ray segments without making the layout overlay wait.
    latestPayload = needsOverlay(snapshot.design)
      ? { result: null, design: snapshot.design, revision: snapshot.design.revision ?? 0 } : null;
    const enabledRouteCount = (snapshot.design.portRoutes ?? []).filter((route) => route.enabled !== false).length;
    publishPortRoutedRenderStatus({
      active: enabledRouteCount > 0,
      state: enabledRouteCount > 0 ? 'tracing' : 'idle',
      rayCount: 0,
      routeCount: enabledRouteCount,
    });
    scheduleDraw();
    if (!hasRenderableNonSequentialContent(snapshot.design)) {
      traceTimer = null;
      return;
    }
    traceTimer = window.setTimeout(() => {
      traceTimer = null;
      const activeConfiguration = readActiveConfiguration();
      const savedRoutes = activeConfiguration?.portRoutes ?? snapshot.design.portRoutes ?? [];
      const automaticScene = activeConfiguration?.assemblyRoutingMode === 'automatic-scene';
      const renderSegmentLimit = Math.min(250000, Math.max(
        snapshot.design.traceSettings?.renderSegmentLimit ?? 12000,
        opticalRenderRayCount * 3 * Math.max(1, enabledRouteCount) * 24,
      ));
      const tracePromise = activeConfiguration && (automaticScene || savedRoutes.some((route) => route.enabled !== false))
        ? runPortRoutedTrace(activeConfiguration, {
          samplePurpose: 'render',
          spatialSamples: opticalRenderRayCount,
          launchPattern: renderRayLaunchPattern,
          spectralSamples: 3,
          renderRayLimit: renderSegmentLimit,
        }).then(adaptPortRoutedRenderResult)
        : runNonSequentialTrace(snapshot.design, 'preview');
      void tracePromise.then((result) => {
        if (disposed || token !== traceToken) return;
        deliver({ result, design: snapshot.design, revision: snapshot.design.revision ?? 0 });
      }).catch((error) => {
        if (token !== traceToken) return;
        console.error('[NonSequentialRender] Preview trace failed:', error);
        publishPortRoutedRenderStatus({
          active: enabledRouteCount > 0,
          state: 'error',
          rayCount: 0,
          routeCount: enabledRouteCount,
          message: error instanceof Error ? error.message : String(error),
        });
      });
    }, delayMs);
  };
  const domListener = (event: Event) => deliver((event as CustomEvent<OverlayPayload>).detail);
  const redrawListener = () => {
    // The base Render redraw restores its sequential camera. Re-fit the hybrid
    // X-Z bench plane afterwards so sections downstream of fold mirrors remain
    // visibly folded instead of collapsing onto the original straight axis.
    lastAssemblyFitKey = null;
    lastRoutedFitKey = null;
    scheduleDraw();
  };
  const visibilityListener = (event: Event) => {
    const detail = (event as CustomEvent<{ visible?: boolean }>).detail;
    showConnections = detail?.visible === true;
    if (!showConnections) {
      hoveredConnectionId = null;
      hideTooltip();
    }
    scheduleDraw();
  };
  const routeSelectionListener = (event: Event) => {
    const detail = (event as CustomEvent<{ routeId?: string | null }>).detail;
    selectedRouteId = detail?.routeId ? String(detail.routeId) : null;
    try {
      if (selectedRouteId) localStorage.setItem(RENDER_SELECTED_ROUTE_STORAGE_KEY, selectedRouteId);
      else localStorage.removeItem(RENDER_SELECTED_ROUTE_STORAGE_KEY);
    } catch (_) {}
    selectedConnectionId = null;
    scheduleDraw();
  };
  const raySamplingListener = (event: Event) => {
    const detail = (event as CustomEvent<RenderRaySamplingDetail>).detail ?? {};
    const nextRayCount = normalizeRenderRayCount(detail.rayCount ?? opticalRenderRayCount);
    const nextPattern = normalizeRenderRayLaunchPattern(detail.launchPattern ?? renderRayLaunchPattern);
    if (nextRayCount === opticalRenderRayCount && nextPattern === renderRayLaunchPattern) return;
    opticalRenderRayCount = nextRayCount;
    renderRayLaunchPattern = nextPattern;
    try {
      localStorage.setItem(RENDER_OPTICAL_RAY_COUNT_STORAGE_KEY, String(opticalRenderRayCount));
      localStorage.setItem(RENDER_RAY_LAUNCH_PATTERN_STORAGE_KEY, renderRayLaunchPattern);
    } catch (_) {}
    scheduleTrace(readActiveCoherentDesign(), 0);
  };
  window.addEventListener('coopt:nonsequential-trace-updated', domListener);
  const updateLayers = () => {
    visibility = readLayoutVisibility();
    const scene = activeScene();
    if (scene) { applyLayoutVisibility(scene, visibility); renderScene(); }
  };
  window.addEventListener(layoutVisibilityEvent, updateLayers);
  const redrawDisplay = () => scheduleDraw();
  window.addEventListener(drawingOptionsEvent,redrawDisplay);
  const layoutStorageListener = (event: StorageEvent) => {
    if (!event.key || event.key === layoutVisibilityKey) updateLayers();
    if (!event.key || event.key === 'systemConfigurations') scheduleDraw();
  };
  window.addEventListener('storage', layoutStorageListener);
  window.addEventListener('coopt:system-configurations-updated', redrawListener);
  window.addEventListener('coopt:render-redraw-complete', redrawListener);
  window.addEventListener(RENDER_CONNECTIONS_VISIBILITY_EVENT, visibilityListener);
  window.addEventListener(OPTICAL_ROUTE_SELECTED_EVENT, routeSelectionListener);
  window.addEventListener(RENDER_RAY_SAMPLING_EVENT, raySamplingListener);
  const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(projectChannelName(NONSEQUENTIAL_TRACE_CHANNEL)) : null;
  if (channel) channel.onmessage = (event) => deliver(event.data as OverlayPayload);
  const unsubscribeDesign = subscribeActiveCoherentDesign((snapshot) => scheduleTrace(snapshot));
  scheduleTrace(readActiveCoherentDesign(), 0);
  const disposeOverlay = () => {
    if (disposed) return;
    disposed = true;
    traceToken += 1;
    if (drawTimer !== null) window.clearTimeout(drawTimer);
    if (traceTimer !== null) window.clearTimeout(traceTimer);
    window.removeEventListener('coopt:nonsequential-trace-updated', domListener);
    window.removeEventListener(layoutVisibilityEvent, updateLayers);
    window.removeEventListener(drawingOptionsEvent,redrawDisplay);
    window.removeEventListener('storage', layoutStorageListener);
    window.removeEventListener('coopt:system-configurations-updated', redrawListener);
    window.removeEventListener('coopt:render-redraw-complete', redrawListener);
    window.removeEventListener(RENDER_CONNECTIONS_VISIBILITY_EVENT, visibilityListener);
    window.removeEventListener(OPTICAL_ROUTE_SELECTED_EVENT, routeSelectionListener);
    window.removeEventListener(RENDER_RAY_SAMPLING_EVENT, raySamplingListener);
    if (boundCanvas) {
      boundCanvas.removeEventListener('pointermove', handlePointerMove);
      boundCanvas.removeEventListener('pointerleave', handlePointerLeave);
      boundCanvas.removeEventListener('click', handleClick);
      boundCanvas.style.cursor = '';
    }
    tooltip?.remove();
    clearNonSequentialOverlay();
    unsubscribeDesign();
    channel?.close();
    if (runtimeWindow.__cooptDisposeNonSequentialRenderOverlay === disposeOverlay) {
      try { delete runtimeWindow.__cooptDisposeNonSequentialRenderOverlay; } catch (_) {
        runtimeWindow.__cooptDisposeNonSequentialRenderOverlay = undefined;
      }
    }
  };
  runtimeWindow.__cooptDisposeNonSequentialRenderOverlay = disposeOverlay;
  return disposeOverlay;
}
