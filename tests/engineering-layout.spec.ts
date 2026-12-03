import { expect, test, type Locator } from '@playwright/test';

test.use({ locale: 'ja-JP', viewport: { width: 1320, height: 880 } });

async function expectAligned(controls: Locator) {
  await expect(controls.first()).toBeVisible();
  const bounds = await controls.evaluateAll(elements => elements.map(element => {
    const box = element.getBoundingClientRect();
    return { center: box.top + box.height / 2, height: box.height, checkbox: element.matches('input[type="checkbox"]') };
  }));
  expect(bounds.length).toBeGreaterThan(1);
  for (const box of bounds) {
    expect(Math.abs(box.center - bounds[0].center)).toBeLessThanOrEqual(0.5);
    if (!box.checkbox) expect(box.height).toBe(32);
  }
}

for (const mode of ['sensitivity-analysis', 'tolerance-analysis']) {
  test(mode + ' vertically aligns setup fields and actions', async ({ page: workspace, context }) => {
    await workspace.goto('./');
    await expect(workspace.locator('.win-menubar')).toBeVisible();
    const page = await context.newPage();
    await page.goto('./?coopt_analysis_window=1&coopt_analysis=' + mode);
    const toolbar = page.locator('.tolerance-commandbar');
    await expectAligned(toolbar.locator(':scope > label select, :scope > button, :scope > details > summary'));

    const add = page.locator('.tolerance-add-controls');
    await add.locator('select').selectOption({ index: 1 });
    await add.locator('button').first().click();
    const row = page.locator('.tolerance-setup tbody tr').first();
    const controls = row.locator('input, select, button');
    await expectAligned(add.locator('select, button'));
    await row.locator('button').hover();
    await expectAligned(controls);

    const compensation = page.locator('.tolerance-compensators');
    if (mode === 'tolerance-analysis') {
      await compensation.locator('summary').click();
      await compensation.locator(':scope > div > button').click();
      await expectAligned(compensation.locator('.tolerance-compensator-row').first().locator('input, button'));
    }

    await page.setViewportSize({ width: 920, height: 620 });
    const lines = await add.locator('button').evaluateAll(buttons => buttons.map(button => {
      const range = document.createRange();
      range.selectNodeContents(button);
      return range.getClientRects().length;
    }));
    expect(lines).toEqual([1, 1]);
    const barBottom = (await toolbar.boundingBox())!;
    const fields = await toolbar.locator(':scope > label select, :scope > button').evaluateAll(elements =>
      elements.map(element => element.getBoundingClientRect().bottom));
    expect(Math.max(...fields)).toBeLessThanOrEqual(barBottom.y + barBottom.height);

    await page.setViewportSize({ width: 840, height: 720 });
    await expectAligned(add.locator('select, button'));
    await expectAligned(controls);
    if (mode === 'tolerance-analysis') {
      const compactRow = compensation.locator('.tolerance-compensator-row').first();
      await expectAligned(compactRow.locator('label:first-child input, label:nth-child(2) input'));
      await expectAligned(compactRow.locator('label:nth-child(3) input, button'));
    }
  });
}
