import { expect, test } from '@playwright/test';

test.use({ locale: 'ja-JP' });

test('Image-height layout traces the stop rim on first open and after changing ray density', async ({ page }) => {
  const stopRadius = 4.682305610947847;
  const rows = [
    ['Object', 'INF', 'INF', 'AIR', 15],
    ['', 23, 4, 'N-BK7', 9],
    ['', -72, 3, 'AIR', 9],
    ['', -32, 2, 'N-F2', 8],
    ['', 28, 1.5, 'AIR', 8],
    ['Stop', 'INF', 1.5, 'AIR', stopRadius],
    ['', 70, 4, 'N-BK7', 8],
    ['', -23, 44, 'AIR', 8],
    ['Image', 'INF', 0, 'AIR', 24],
  ].map(([type, radius, thickness, material, semidia], id) => ({
    id, 'object type': type, surfType: 'Spherical', apertureShape: 'Circular',
    radius, thickness, material, semidia,
  }));
  const object = [0, 15.143315, 21.633308].map((yHeightAngle, i) => ({
    id: i + 1, enabled: true, position: 'ImageHeight', xHeightAngle: 0, yHeightAngle, angle: 0,
  }));
  const source = [{ id: 1, wavelength: 0.5875618, primary: 'Primary Wavelength', weight: 1 }];
  const config = { id: '1', name: 'Triplet', source, object, opticalSystem: rows,
    designConnections: [], opticalSurfaces: [], meritFunction: [], systemData: {},
    opticalSubsystems: [{ id: 'sequential', name: 'Triplet', source: 'rows', pathId: 'main', visible: true,
      positionMm: [0, 0, 0], rotationDeg: [0, 0, 0], rows }],
  };

  await page.addInitScript(() => localStorage.setItem('coopt.ui.language', 'ja'));
  await page.goto('./', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof window.__loadAllDataObjectIntoApp === 'function');
  await page.evaluate(model => window.__loadAllDataObjectIntoApp(model, { filename: 'triplet.json' }),
    { source, object, systemData: {}, meritFunction: [], systemRequirements: [],
      configurations: { activeConfigId: '1', configurations: [config], systemRequirements: [], meritFunction: [] } });
  const nav = page.getByRole('button', { name: 'ナビゲーターを開く', exact: true });
  await nav.click();
  const layout = page.locator('.win-tree-leaf').filter({ hasText: /^光学配置$/ });
  if (!await layout.count()) await page.locator('.win-tree-subgroup-label').filter({ hasText: '光学系' }).click();
  await layout.click();
  const frameHost = page.locator('iframe[data-coopt-window="render"]');
  const frame = (await (await frameHost.elementHandle())!.contentFrame())!;
  const count = frame.locator('#render-ray-count');
  const options = frame.getByRole('button', { name: 'オプション', exact: true });

  async function checkEdges(axis: string, count: number) {
    const axes = axis === '3D' ? ['x', 'y'] : [axis === 'XZ' ? 'x' : 'y'];
    await expect.poll(() => frame.evaluate(({ axis, count, axes, radius }) => {
      const scene = window.scene ?? window.getScene?.();
      const camera = window.camera ?? window.getCamera?.();
      if (!scene || !camera || (scene.userData.renderSectionAxis || '3D') !== axis) return false;
      const hits: { field: number; x: number; y: number }[] = [];
      const ids: string[] = [];
      scene.traverseVisible(line => {
        if (!line.userData.isRayLine || !line.layers.test(camera.layers)) return;
        for (const span of line.userData.raySpans) ids.push(span.objectId);
        const field = Number(String(line.userData.objectId).match(/-obj(\d+)/)?.[1]);
        const pts = line.geometry.getAttribute('position');
        for (let i = 0; i < pts.count; i++) {
          const p = line.localToWorld(new window.THREE.Vector3().fromBufferAttribute(pts, i));
          if (Math.abs(p.z - 10.5) < 1e-5) hits.push({ field, x: p.x, y: p.y });
        }
      });
      // Confirm ray identity from the uploaded spans, independently of stop-aiming residuals.
      if (count === 1) return ids.length === 3 && hits.length === 3 && [0,1,2].every(field=>
        ids.some(id=>id.startsWith('chief-obj'+field+'-ray')) && hits.some(p=>p.field===field));
      if (hits.filter(hit => hit.field === 0).length !== 2 * Math.floor(count / 2) + 1) return false;
      // S1 clips the lower meridional marginal ray at full field. It must stay absent.
      return [0, 1, 2].every(field => axes.every(coord => [-1, 1].every(sign => {
        const present = hits.some(p => p.field === field && Math.abs(p[coord] - sign * radius) < 2e-5);
        return present === !(field === 2 && coord === 'y' && sign === -1);
      })));
    }, { axis, count, axes, radius: stopRadius }), { timeout: 30000 }).toBe(true);
  }

  await checkEdges('3D', 6); // No option change to trigger the initial draw.
  for (const [label, axis] of [['3D', '3D'], ['Y-Z', 'YZ'], ['X-Z', 'XZ']]) {
    if (axis !== '3D') await frame.getByRole('button', { name: label, exact: true }).click();
    if (!await count.isVisible()) await options.click();
    await count.fill('');
    await expect(count).toHaveValue('');
    await count.press('1');
    await count.press('Enter');
    await expect(count).toHaveValue('1');
    await checkEdges(axis, 1);
    for (const n of [10, 7, 6]) {
      await count.fill('');
      await count.pressSequentially(String(n));
      await expect(count).toHaveValue(String(n));
      await count.press('Tab');
      await checkEdges(axis, n);
    }
  }
});
