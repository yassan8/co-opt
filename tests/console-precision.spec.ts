import {expect,test} from '@playwright/test';
import {readFileSync} from 'node:fs';

test.use({locale:'ja-JP'});
test('precision changes reformat existing output but preserve text and original JSON',async({page})=>{
  await page.goto('./');
  await page.getByRole('button',{name:'表示',exact:true}).click();
  await page.getByRole('button',{name:'システムコンソール',exact:true}).click();
  const panel=page.locator('.command-workspace');
  const input=panel.getByLabel('光学コマンド入力'), log=panel.getByRole('log');
  const settings=page.locator('.win-mdi-window').filter({has:page.locator('iframe[src*="coopt_settings_window"]')});
  const digits=settings.frameLocator('iframe').getByLabel('小数点以下の桁数');
  async function precision(n:string){
    await page.getByRole('button',{name:'設定',exact:true}).click();
    await digits.selectOption(n);
    await settings.locator('.win-mdi-titlebar').getByRole('button',{name:'閉じる',exact:true}).click();
  }
  const command='LEN NEW; TIT "Model 1.234567"; S1 THI 12.3456789012345; S1 A4 -1.23456789e-7; S1 SLB "003.4567"; WL 450nm 587.5618nm 650nm; REF 2; S1 SUR; LIS COM';
  await input.fill(command);await input.press('Enter');
  await expect(input).toHaveValue('');
  await expect(log.locator('.is-error')).toHaveCount(0);
  const row=log.locator('.is-result').filter({hasText:/^S1\*?\s+.*A4=/}).last();
  await precision('2');
  await expect(row).toContainText('12.35');
  await expect(row).toContainText('A4=-1.23e-7');
  await expect(log.locator('.is-command').last()).toContainText(command);
  await expect(log).toContainText('S1: 003.4567');
  await expect(log).toContainText('基準波長: W2 = 0.59 µm');
  await precision('15');
  await expect(row).toContainText('12.345678901234500');
  await expect(row).toContainText('A4=-0.000000123456789');
  await precision('2');
  await input.fill('{"op":"save"}');await input.press('Enter');
  const result=panel.locator('#coopt-json-result');
  await expect(result).toHaveValue(/"wavelength":0\.59/);
  expect(JSON.parse(await result.inputValue()).ok).toBe(true);
  await expect(result).toHaveValue(/003\.4567/);
  const download=page.waitForEvent('download');
  await panel.locator('.command-json__tools button').last().click();
  const full=readFileSync((await (await download).path())!,'utf8');
  expect(full).toContain('12.3456789012345');
  expect(full).toContain('0.5875618');
  await precision('auto');
  await expect(result).toHaveValue(full);
});
