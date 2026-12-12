import { getUiLanguage } from './ui-language';

// Keep the numerical report and the text shared with other windows unchanged.
const headings:Record<string,string> = {
  "System Data": "光学系データ",
  "Calculation Time": "計算日時",
  "Primary Optical System Data": "光学系の主要諸量",
  "Primary Wavelength": "基準波長",
  "Effective Focal Length": "有効焦点距離",
  "Back Focal Length": "バックフォーカス",
  "Reference Focal Length": "基準焦点距離",
  "Normalized Focal Length": "規格化焦点距離",
  "Focal Length": "焦点距離",
  "Princ.Plane 1": "第1主平面",
  "Princ.Plane 2": "第2主平面",
  "Image Distance": "像距離",
  "Object Distance": "物体距離",
  "Infinity (infinite object)": "無限遠（無限遠物体）",
  "Total System Length": "光学系全長",
  "Exit Pupil Magnification": "射出瞳倍率",
  "Exit Pupil Diameter": "射出瞳径",
  "Exit Pupil Position": "射出瞳位置",
  "Paraxial Magnification": "近軸倍率",
  "Object Space": "物体側",
  "Image Space": "像側",
  "Paraxial Working F#": "近軸の実効F値",
  "Pupil Calculation": "瞳の計算",
  "from last surface": "最終面から",
  "Entrance Pupil Position": "入射瞳位置",
  "Entrance Pupil Diameter": "入射瞳径",
  "Entrance Pupil Magnification": "入射瞳倍率",
  "Exit Pupil Calculation Details": "射出瞳の計算詳細",
  "Chief/Marginal Ray Tracing (New Method)": "主光線と周辺光線の追跡",
  "Method": "計算方法",
  "Formula": "計算式",
  "Status": "状態",
  "Calculation Parameters": "計算条件",
  "Stop Surface Radius": "絞り半径",
  "Stop→Image Magnification": "絞りから像面までの倍率",
  "Warning": "注意",
  "Calculation Steps": "計算手順",
  "Final Calculation": "最終計算",
  "Result": "結果",
  "Surface Details": "面の詳細",
  "Surface": "面",
  "Object": "物体",
  "Image": "像面",
  "Stop": "絞り",
  "Refractive Index": "屈折率",
  "Index": "屈折率",
  "Power": "屈折力",
  "Radius": "曲率半径",
  "Thickness": "面間隔",
  "Abbe": "アッベ数",
  "Angle": "角度",
  "Height": "高さ",
  "Paraxial calculation failed.": "近軸計算に失敗しました。",
  "Third-Order Aberration Coefficients": "三次収差係数",
  "Chromatic Aberration Wavelength Range": "色収差の波長範囲",
  "Paraxial Chief Ray Trace Data": "近軸主光線の追跡結果",
  "Normalized by Reference Focal Length": "基準焦点距離で規格化",
  "Auxiliary Terms": "補助項",
  "Note: Initial chief-ray angle/height are optimized to preserve symmetry": "初期の主光線角と高さは対称性を保つよう調整しています",
  "unit": "単位",
  "TOTAL": "合計",
  "Field": "視野",
  "Infinity": "無限遠",
  "Seidel coefficients calculation failed.": "ザイデル収差係数の計算に失敗しました。",
  "Seidel coefficients calculation error": "ザイデル収差係数の計算エラー"
};
const terms = new RegExp(Object.keys(headings).sort((a,b)=>b.length-a.length)
  .map(s=>s.replace(/[.*+?^${}()|[\]{}\\]/g,'\\$&')).join('|'),'g');

export function systemReport(text:string){
  if (getUiLanguage()!=='ja') return text;
  return text.split('\n').map(line=>{
    const translated = line.replace(terms,key=>headings[key]);
    const split = translated.match(/^([^:\t]+):\s+(.*)$/);
    if (!split) return translated;
    const [,label,value] = split;
    const width = label.replace(/[^\x00-\x7f]/g,'  ').length;
    return label+'　'+' '.repeat(Math.max(1,32-width))+value;
  }).join('\n');
}
