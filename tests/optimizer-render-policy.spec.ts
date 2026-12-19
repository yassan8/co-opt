import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { exportProject } from './lens-sheet-helpers';
import { optimizerCompute, reportOptimizerCompute } from '../optimization/compute-report';

test.use({ locale: 'ja-JP' });
const name = 'Cooke Triplet Start.json';
const model = JSON.parse(readFileSync('Examples/' + name, 'utf8'));

test('failed native probes and fallback attempts never count as GPU or native results', () => {
  const fallback = optimizerCompute('shared', { kktNativeBatchFdFallbacks: 4, kktWasmPilotMisses: 8 });
  expect(fallback.engines).toEqual(['TypeScript']);
  expect(fallback.cudaUsed).toBe(false);
  expect(optimizerCompute('shared', { nativeSpotBatches: 1 }).engines).toEqual(['TypeScript', 'Rust']);
  expect(optimizerCompute('shared', { kktParallelSpotColumns: 1 }).engines).toEqual(['TypeScript', 'WASM', 'Web Workers']);
  expect(optimizerCompute('native').engines).toEqual(['Rust']);
  const dispatch={nativeSpotBatches:1,cubeclAimBatches:1};
  expect(optimizerCompute('shared',dispatch).cudaUsed).toBe(false);
  expect(optimizerCompute('shared',{...dispatch,cubeclAimedRays:500,cubeclTracedRays:490,cubeclDifferentiatedRays:410})).toMatchObject({
    device:'CPU+GPU',cudaUsed:true,cubeclUsed:true,gpuAimedRays:500,gpuAimBatches:1,gpuTracedRays:490,gpuDifferentiatedRays:410,
  });
  const cpu = optimizerCompute('shared', { kktNativeBatchFdHits: 2, kktWasmPilotHits: 3, kktMtfWorkerPoolCalls: 1 });
  expect(cpu.engines).toEqual(['TypeScript', 'Rust', 'WASM', 'Web Workers']);
  expect(reportOptimizerCompute({ onCompute() { throw new Error('detached observer'); } }, cpu)).toEqual(cpu);
  expect(cpu.cudaUsed).toBe(false);
});

for (const initiallyOpen of [false, true]) {
  test('Cooke SQP refreshes only existing views, layout open = ' + initiallyOpen, async ({ page, context }) => {
    test.setTimeout(165000);
    page.on('dialog', d => d.accept());
    await page.goto('./', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp === 'function');
    await page.evaluate(data => window.__loadAllDataObjectIntoApp(data.model, { filename: data.name }), { model, name });
    const top = page.getByRole('menubar');
    const render = page.locator('iframe[data-coopt-window="render"]');
    if (initiallyOpen) {
      await top.getByRole('button', { name: '表示', exact: true }).click();
      await page.getByRole('menu').getByRole('button', { name: '光学配置', exact: true }).click();
      const layout = (await (await render.elementHandle())!.contentFrame())!;
      await layout.waitForFunction(() => typeof (window as any).__cooptRenderWindowRedraw === 'function');
      await layout.getByRole('button',{name:'Y-Z',exact:true}).click();
      await layout.waitForFunction(()=> (window.scene ?? window.getScene?.())?.userData.renderSectionAxis==='YZ');
      await layout.evaluate(() => {
        const w = window as any;
        const redraw = w.__cooptRenderWindowRedraw;
        w.testRedraws = 0;
        w.stopChecks = [];
        w.__cooptRenderWindowRedraw = async function (...args: any[]) {
          const rows = args[0];
          const frame = rows?.length ? ++w.testRedraws : 0;
          const result = await redraw.apply(this, args);
          if (frame) {
            const stop = rows.findIndex((row:any)=>row['object type']==='Stop');
            const z = rows.slice(1,stop).reduce((sum:number,row:any)=>sum+Number(row.thickness),0);
            const r = Number(rows[stop]?.semidia);
            // Inspect the committed scene AND the next asynchronous overlay.
            const check = () => {
              if (frame !== w.testRedraws) return;
              const scene = w.scene ?? w.getScene();
              const camera = w.camera ?? w.getCamera();
              const tips:number[][] = [];
              scene.traverseVisible((node:any)=>{
                if (node.userData.type!=='apertureStopChevron' || !node.layers.test(camera.layers)) return;
                const p = node.localToWorld(new w.THREE.Vector3().fromBufferAttribute(node.geometry.getAttribute('position'),1));
                tips.push([p.z,p.y]);
              });
              w.stopChecks.push({z,r,tips});
            };
            check();
            setTimeout(check,85);
          }
          return result;
        };
      });
    }
    await top.getByRole('button', { name: '最適化', exact: true }).click();
    const frame = page.frameLocator('iframe[src*="coopt_optimize_window"]');
    await expect(frame.locator('select[data-coopt-optimize-grid]')).toHaveValue('32');
    await expect(frame.getByRole('checkbox', {name: /採択したステップ/})).toBeChecked();
    const ad=frame.locator('input[data-coopt-ad]');
    await expect(ad).toBeChecked();
    if (initiallyOpen) await ad.uncheck();
    await page.evaluate(() => {
      const host = window as any;
      host.attempts = [];
      for (const key of ['handleRender3D', '__cooptOpenRenderWindow']) {
        host[key] = () => host.attempts.push(key);
      }
      host.acceptedUpdates = 0;
      host.addEventListener('coopt:optimizer-lens-preview', (e: any) => {
        if (e.detail.phase === 'accepted') host.acceptedUpdates++;
      });
    });
    const newPages: string[] = [];
    context.on('page', p => newPages.push(p.url()));
    await frame.locator('button[data-coopt-action=calculate]').press('Enter');
    await expect(frame.locator('.optimize-progress-status')).toHaveText('完了', { timeout: 128000 });
    await expect(frame.locator('[data-coopt-compute]')).toHaveAttribute('data-device', 'CPU');
    await expect(frame.locator('[data-coopt-compute]')).toHaveAttribute('data-cuda', 'false');
    const receipt = frame.locator('[data-coopt-compute]');
    await expect(receipt).toHaveAttribute('data-native-rust', 'false');
    await expect(receipt).toHaveAttribute('data-rust-wasm', 'true');
    await expect(receipt).toHaveAttribute('data-rayon', 'false');
    await expect(receipt).toHaveAttribute('data-cubecl', 'false');
    await expect(receipt).toContainText('Rust-WASM');
    if (!initiallyOpen) await frame.locator('.optimize-progress-header').screenshot({ path: test.info().outputPath('compute.png') });
    const compute = await frame.locator('body').evaluate(el =>
      (el.ownerDocument.defaultView as any).OptimizationMVP?.getLastProfile?.()?.compute);
    console.log(JSON.stringify({ compute }));
    expect(compute.cudaUsed).toBe(false);
    expect(compute.rayonWorkers).toBe(0);
    await expect(frame.locator('[data-coopt-ad-count]')).toHaveAttribute('data-coopt-ad-count',String(compute.adJacobianCalls));
    if (initiallyOpen) {
      expect(compute.adJacobianCalls).toBe(0);
      expect(compute.fdJacobianCalls).toBeGreaterThan(0);
    } else {
      const trials = await frame.locator('body').evaluate(el =>
        (el.ownerDocument.defaultView as any).OptimizationMVP?.getLastProfile?.()?.counts?.kktDirectLimitTrials);
      expect(trials).toBeGreaterThan(0);
      expect(compute.adJacobianCalls).toBeGreaterThan(0);
      expect(compute.adFallbacks).toBe(0);
      // All 8 fields × 3 wavelengths now reach their stop targets in the shared
      // Cooke trace. Off-target fallback has its own test in spot-jacobian.test.mjs.
      expect(compute.fdSpotRows).toBe(0);
      expect(compute.mixedJacobians).toBe(0);
      expect(compute.adSpotRows).toBe(compute.adJacobianCalls * 24);
      const score = Number((await frame.locator('body').innerText()).match(/評価値\s*([0-9.]+)/)?.[1]);
      const saved = await exportProject(page);
      expect(saved.configurations.optimizationRules.runSettings.autoDiff).toBe(true);
      const spots = saved.systemRequirements.find((row: any) => row.operand === 'SPOT_SIZE_ANNULAR');
      expect(spots.current).toBeCloseTo(score, 2);
      for (const row of saved.systemRequirements.filter((r: any) => r.sqpRole === 'constraint')) {
        expect(row.status).toBe('OK');
      }
      expect(await page.evaluate(() => !!(window as any).systemRequirementsEditor)).toBe(false);
    }
    expect(compute.engines).toContain('WASM');
    expect(compute.wasmSpotBatches + compute.workerSpotColumns).toBeGreaterThan(0);
    const actual = await page.evaluate(() => {
      const host = window as any;
      const layout = document.querySelector<HTMLIFrameElement>('iframe[data-coopt-window="render"]');
      return { requests: host.attempts, accepted: host.acceptedUpdates, redraws: (layout?.contentWindow as any)?.testRedraws || 0 };
    });
    console.log(JSON.stringify({ initiallyOpen, ...actual }));
    expect(actual.accepted).toBeGreaterThan(0);
    expect(actual.requests).toEqual([]);
    expect(newPages).toEqual([]);
    await expect(render).toHaveCount(initiallyOpen ? 1 : 0);
    if (initiallyOpen) {
      expect(actual.redraws).toBeGreaterThan(0);
      const drawing = (await (await render.elementHandle())!.contentFrame())!;
      const checks = await drawing.evaluate(()=>(window as any).stopChecks);
      expect(checks.length).toBeGreaterThan(0);
      for (const {z,r,tips} of checks) {
        expect(tips).toHaveLength(2);
        for (const [position,height] of tips) {
          expect(position).toBeCloseTo(z,4);
          expect(Math.abs(height)).toBeCloseTo(r,4);
        }
        expect(tips[0][1]*tips[1][1]).toBeLessThan(0);
      }
    }
    await expect(frame.locator('[data-coopt-compute]')).toContainText(/CPU.*CUDA.*未使用/);
  });
}
