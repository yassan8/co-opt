import { expect, type Page, type Locator } from '@playwright/test';

// An exported loader alone can still belong to the startup navigation.
// Wait for the main document and the editor that will receive the new lens.
export async function waitForProjectLoader(page: Page) {
  await page.waitForFunction(() => {
    const w=window as any;
    return !w.__cooptCacheRedirect && w.__cooptReactMounted && w.__cooptMainReady &&
      w.getWASMSystem?.()?.isWASMReady && typeof w.__loadAllDataObjectIntoApp==='function' &&
      !w.__cooptFileLoadInProgress && w.tableOpticalSystem?.initialized!==false;
  });
}

export async function expectConstraintGroups(menu: Locator) {
  await expect(menu.locator('optgroup')).toHaveCount(14);
  for (const [label, key] of [
    ['多層膜・偏光', 'FILM_R'], ['回折・物理光学伝搬', 'WAVE_FWHM_X'],
    ['投光・受光', 'RX_EFF'], ['投影パターン', 'PROJ_HEIGHT'],
  ]) {
    await expect(menu.locator('optgroup[label="'+label+'"] option[value="'+key+'"]')).toHaveCount(1);
  }
}

export async function editCell(cell: Locator,value: string,confirm='Enter') {
  await cell.click();
  await cell.press('F2');
  const input=cell.getByRole('textbox');
  await input.fill(value);
  await input.press(confirm);
}

export async function pasteCells(cell: Locator,tsv: string) {
  await cell.click();
  await cell.evaluate((td,text)=>{
    const clipboardData=new DataTransfer();
    clipboardData.setData('text/plain',text);
    td.dispatchEvent(new ClipboardEvent('paste',{clipboardData,bubbles:true,cancelable:true}));
  },tsv);
}

export async function exportProject(page: Page) {
  await page.evaluate(() => {
    delete (window as any).testSavedAssembly;
    (window as any).showSaveFilePicker = async () => ({
      name:'lens-assembly.json', createWritable:async () => ({
        write:async (text:string) => { (window as any).testSavedAssembly = JSON.parse(text); },close:async () => {},
      }),
    });
  });
  await page.getByRole('menubar').getByRole('button',{name:'ファイル',exact:true}).click();
  await page.getByRole('menu').getByRole('button',{name:'名前をつけて保存…',exact:true}).click();
  await page.waitForFunction(()=>!!(window as any).testSavedAssembly);
  return page.evaluate(()=>(window as any).testSavedAssembly);
}
