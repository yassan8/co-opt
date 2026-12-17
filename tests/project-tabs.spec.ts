import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

test.use({ locale: 'ja-JP', viewport: { width: 1400, height: 900 } });

async function open(page: Page, file: string) {
  await page.goto('./', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.getWASMSystem?.()?.isWASMReady && !!window.__loadAllDataObjectIntoApp);
  const model = JSON.parse(readFileSync('Examples/' + file, 'utf8'));
  await page.evaluate(([m, filename]) => window.__loadAllDataObjectIntoApp(m, { filename }), [model, file]);
}

test('Qcon keeps eleven fields and three wavelengths when another tab opens a triplet', async ({ page, context }) => {
  await open(page, '20260802_optimize_qcon_surf.json');
  const nav = page.getByRole('button', { name: 'ナビゲーターを開く', exact: true });
  if (await nav.isVisible()) await nav.click();
  await page.locator('.win-tree-leaf').filter({ hasText: /^評価・制約$/ }).click();
  await page.getByRole('gridcell', { name: '1 制約', exact: true }).click();
  await page.getByRole('button', { name: /内訳/ }).click();
  const labels = page.locator('.requirement-matrix tbody th');
  const values = page.locator('.requirement-matrix tbody td');
  await expect(labels).toHaveCount(11, { timeout: 60000 });
  await expect(values).toHaveCount(33);
  const expectedLabels = await labels.allInnerTexts();
  const expectedValues = await values.allInnerTexts();
  expect(expectedLabels.slice(-2)).toEqual(['10: x=0, y=19.47', '11: x=0, y=21.63']);
  expect(expectedValues.every(v => Number.isFinite(parseFloat(v)))).toBe(true);
  const heights = (p: Page) => p.evaluate(() => window.getActiveConfiguration().object.map((row: any) => row.yHeightAngle));
  const second = await context.newPage();
  try {
    await open(second, 'Cooke Triplet Start.json');
    await page.bringToFront();
    await page.evaluate(async () => {
      await window.systemRequirementsEditor.evaluateAndUpdateNow({ reason: 'manual-eval' });
    });
    expect(await heights(second)).toHaveLength(8);
    expect(await heights(page)).toHaveLength(11);
    await expect(labels).toHaveText(expectedLabels);
    await expect(values).toHaveText(expectedValues);
    const rms = await page.evaluate(() => window.systemRequirementsEditor.getData()[0].current);
    expect(rms).toBeCloseTo(668.459537, 5);
  } finally {
    await second.close();
  }
});

test('coherent project messages reach the render frame but never replace a design in another tab', async ({ page, context }) => {
  // Observe real deliveries. The two projects intentionally have identical
  // configuration IDs, so matching IDs alone would not isolate their changes.
  await context.addInitScript(() => {
    const record = (window as any).__projectMessages = { names: [] as string[], updates: [] as string[] };
    const Channel = window.BroadcastChannel;
    window.BroadcastChannel = class extends Channel {
      constructor(name: string) {
        super(name);
        if (!/^coopt-(coherent-design|nonsequential-trace)-/.test(name)) return;
        record.names.push(name);
        this.addEventListener('message', event => {
          if (event.data?.reason === 'project-isolation') record.updates.push(name);
        });
      }
    };
  });
  const observe = (p: Page) => p.evaluate(() => (window as any).__projectMessages);
  const render = async (p: Page) => {
    await open(p, 'Michelson_Interferometer.json');
    const activate = async (label: RegExp) => {
      const nav = p.getByRole('button', { name: 'ナビゲーターを開く', exact: true });
      if (await nav.isVisible()) await nav.click();
      await p.locator('.win-tree-leaf').filter({ hasText: label }).click();
    };
    await activate(/^光学配置$/);
    const view = p.frameLocator('iframe[data-coopt-window="render"]').locator('body');
    const channels = () => view.evaluate(() => (window as any).__projectMessages);
    await expect.poll(async () => (await channels()).names).toEqual(expect.arrayContaining([
      expect.stringMatching(/^coopt-coherent-design-/), expect.stringMatching(/^coopt-nonsequential-trace-/),
    ]));
    return { activate, channels };
  };
  const first = await render(page);
  const second = await context.newPage();
  try {
    const other = await render(second);
    const ids = new Set((await first.channels()).names);
    expect((await other.channels()).names.some((key:string) => ids.has(key))).toBe(false);
    await other.activate(/^干渉縞解析/);
    const signal = second.frameLocator('iframe[src*="coherent-interferometer"]');
    await expect(signal.locator('.plane-signal')).toBeVisible();
    await expect(signal.getByRole('button', { name: '光学系の検出器', exact: true })).toHaveCount(0);
    await expect(signal.getByRole('button', { name: '校正付き走査', exact: true })).toHaveCount(0);
    await expect(signal.locator('.broadband-settings, .calibrated-scan')).toHaveCount(0);
    // Post on the signal frame's actual project channel. The two independent tabs
    // have the same configuration ID, but only sibling views can receive this.
    await signal.locator('.plane-signal').evaluate(()=>{
      const name=(window as any).__projectMessages.names.find((s:string)=>s.startsWith('coopt-coherent-design-'));
      if (!name) throw Error('Missing coherent project channel');
      const ch=new BroadcastChannel(name);
      ch.postMessage({reason:'project-isolation'});
      ch.close();
    });
    await expect.poll(async () => (await other.channels()).updates.length).toBeGreaterThan(0);
    await expect.poll(async () => (await observe(second)).updates.length).toBeGreaterThan(0);
    expect((await first.channels()).updates).toEqual([]);
    expect((await observe(page)).updates).toEqual([]);
  } finally {
    await second.close();
  }
});
