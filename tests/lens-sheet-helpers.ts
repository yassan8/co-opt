import { expect, type Page, type Locator } from '@playwright/test';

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
