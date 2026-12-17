import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

test.use({ locale: 'ja-JP' });

for (const original of [false, true]) {
  test('28–400 Wide transmits a parallel fan in every view at ' + (original ? '21.6 mm' : 'all eight heights'), async ({page}) => {
    const filename = 'WO2023090050A1_NIKKOR_Z_28-400mm_f4-8_VR_Estimated.json';
    const model = JSON.parse(readFileSync('Examples/' + filename, 'utf8'));
    const configs = model.configurations.configurations;
    const heights = Array.from({length: 8}, (_, i) => Number((21.633 * i / 7).toFixed(9)));
    for (const data of [model, ...configs]) {
      expect(data.object.map(row => row.yHeightAngle)).toEqual(heights);
    }
    const wide = configs[0];
    expect(wide.name).toMatch(/^Wide/);
    expect(model.configurations.activeConfigId).toBe(wide.id);
    // Save omits generated trace tables. The active subsystem owns the
    // surfaces and its configuration carries the pupil settings.
    const rows = wide.opticalSubsystems.find(group => group.id === 'sequential').rows;
    expect(rows).toHaveLength(40);
    expect(rows[14]['object type']).toBe('Stop');
    expect(wide.systemData.paraxialWorkingFNumber).toBe(4.12);
    expect(wide.systemData.entrancePupilDiameterMm).toBeCloseTo(7.00801, 4);
    expect(wide.systemData).toMatchObject(model.systemData);
    if (model.opticalSystem) {
      expect(model.opticalSystem).toEqual(wide.opticalSystem);
      expect(model.systemData).toEqual(wide.systemData);
    }
    await page.goto('./', {waitUntil: 'domcontentloaded'});
    await page.waitForFunction(() => typeof window.__loadAllDataObjectIntoApp === 'function' && window.getWASMSystem?.()?.isWASMReady);
    if (original) {
      wide.object = [wide.object[0], {...wide.object[1], yHeightAngle: 21.6}];
      model.object = wide.object;
      await page.evaluate(({model,filename}) => window.__loadAllDataObjectIntoApp(model, {filename}), {model,filename});
    } else {
      await page.getByRole('menubar').getByRole('button', {name:'ファイル', exact:true}).click();
      const menu = page.getByRole('menu');
      await menu.getByRole('button', {name:/^サンプル/}).click();
      page.once('dialog', dialog => dialog.accept());
      await menu.getByRole('button', {name:filename, exact:true}).click();
      await page.locator('dialog.win-mdi-prompt[open] button[type=submit]').click();
      await page.waitForFunction(() => {
        const state = window.loadSystemConfigurations?.();
        const active = state?.configurations?.find(c => c.id === state.activeConfigId);
        return active?.name.startsWith('Wide') && active.object.length === 8;
      });
    }
    await page.getByRole('button', {name: '表示', exact: true}).first().click();
    await page.getByRole('menu').getByRole('button', {name: '光学配置', exact: true}).click();
    const host = page.locator('iframe[data-coopt-window="render"]');
    const frame = (await (await host.elementHandle())!.contentFrame())!;
    for (const [label, axis] of [['3D','3D'], ['Y-Z','YZ'], ['X-Z','XZ']]) {
      if (axis !== '3D') await frame.getByRole('button', {name: label, exact: true}).click();
      const read = () => frame.evaluate(axis => {
        const w = window as any;
        const scene = w.scene ?? w.getScene?.();
        const camera = w.camera ?? w.getCamera?.();
        if (!scene || !camera || (scene.userData.renderSectionAxis || '3D') !== axis) return [];
        const lines: {field:number, chief:boolean, pts:number[][]}[] = [];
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
            lines.push({field: Number(id.match(/-obj(\d+)/)?.[1]), chief: id.startsWith('chief-'), pts});
          }
        });
        return lines;
      }, axis);
      await expect.poll(async () => (await read()).length, {timeout: 30000}).toBe(7 * wide.object.length);
      const lines = await read();
      for (const [field, row] of wide.object.entries()) {
        const fan = lines.filter(line => line.field === field);
        expect(fan).toHaveLength(7);
        const chief = fan.find(line => line.chief)!.pts;
        expect(chief.at(-1)![1]).toBeCloseTo(axis === 'XZ' ? 0 : row.yHeightAngle, 4);
        const direction = chief[1].map((v,i)=>v-chief[0][i]);
        const length = Math.hypot(...direction);
        const stops = new Set<string>();
        const slope = (pts: number[][], k: number) => (pts[1][k]-pts[0][k]) / (pts[1][2]-pts[0][2]);
        for (const {pts} of fan) {
          if (axis !== 'XZ') {
            // The Y-field bundle has its normal in the YZ plane. XZ hides that component.
            const distance = pts[0].reduce((sum,v,i)=>sum+(v-chief[0][i])*direction[i],0)/length;
            expect(Math.abs(distance)).toBeLessThan(1e-4);
          }
          expect(pts).toHaveLength(rows.length);
          expect(pts.at(-1)![2]).toBeCloseTo(152.058, 4);
          expect(pts[14][2]).toBeCloseTo(71.545, 4);
          expect(Math.hypot(pts[14][0], pts[14][1])).toBeLessThanOrEqual(rows[14].semidia + 1e-5);
          stops.add(pts[14].slice(0, 2).map(v => v.toFixed(4)).join(','));
          for (const k of [0, 1]) expect(slope(pts, k)).toBeCloseTo(slope(chief, k), 5);
        }
        expect(stops.size).toBe(7);
      }
    }
  });
}
