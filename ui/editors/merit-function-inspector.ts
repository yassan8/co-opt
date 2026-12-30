import {zoneDefinitions,zoneKeys} from '../../data/zone-operands';
import {physicalDefinitions,physicalGroups} from '../../data/physical-operands';
import { diagramDefinitions,diagramMetrics } from '../../data/curve-operand-definitions';
// Typed window reference to avoid TypeScript 'as any' syntax in compiled output
declare global {
  interface Window {
    [key: string]: any;
  }
}
const w: Record<string, any> = window;

import { loadSystemConfigurations } from '../../data/table-configuration.ts';

function tryLoadSystemConfigurations(): any {
  try {
    if (typeof localStorage === 'undefined') return null;
    return loadSystemConfigurations();
  } catch {
    return null;
  }
}

/**
 * System Evaluation Inspector Configuration
 * Manages operand definitions and inspector display logic
 */

// Operand definitions in JSON format
// Order: 1. Paraxial (近軸) → 2. 3rd Order Aberrations → 3. Analysis
import { connectedOperandDefinitions } from '../../data/connected-operand-definitions';
const wavefrontRms = (microns: boolean) => ({
    name: microns ? "Wavefront RMS OPD (µm)" : "Wavefront RMS OPD (waves)",
    description: microns ? "RMS wavefront aberration in µm" : "RMS wavefront aberration in waves",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row (1-based, blank=Primary)" },
      { key: "param2", label: "Object idx", description: "Object row (1-based, default 1)" },
      { key: "param3", label: "Sampling", description: "OPD sampling grid (default 32)" }
    ],
    notes: (microns ? "選択波長で波面RMSをµmに換算します。" : "波面RMSを波長単位で求めます。") + "OPDと同じ参照球を使い、ピストンとチルトを除去し、デフォーカスを残します。\n\n［設定］の［波面・OPD］または［OPD］から、構成ごとに近軸射出瞳か実主光線を選択します。実主光線では視野・波長ごとに絞り中心を通る主光線を追跡し、固定像面での主光線位置から光軸との交点までを半径とします。軸上は近軸極限を使います。軸外で交点がなければ計算は失敗します。\n\nサンプリングは瞳の格子数です（32、64、128、256、512など）。"
});
export const OPERAND_DEFINITIONS: Record<string, any> = {
  ...connectedOperandDefinitions,
  // ===== Paraxial (近軸関連) =====
  "FL": {
    name: "Focal Length (FL)",
    description: "Paraxial focal length (System Data)",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row (blank=Primary)" },
      { key: "param2", label: "Axis", description: "blank=Default, X=sagittal/XZ, Y=tangential/YZ" }
    ],
    notes: "System Dataの近軸計算と同じ経路でFLを返します。\n\nλ: Source行番号(1始まり)。空欄/0の場合はPrimary Wavelength。"
  },
  "EFL": {
    name: "Effective Focal Length (EFL)",
    description: "EFL = 1/α(final) with h[1]=1 (System Data)",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row (blank=Primary)" },
      { key: "param2", label: "Blocks", description: "blank/ALL = full system, or blockId list (comma/space separated)" },
      { key: "param3", label: "Axis", description: "blank=Default, X=sagittal/XZ, Y=tangential/YZ" }
    ],
    notes: "System Dataに表示しているEFL（h[1]=1なのでEFL=1/α[final]）を返します。\n\nBlocks(param2):\n- 空欄 / ALL: 全系EFL\n- blockId: そのブロック単体のEFL（ブロックを空気中のサブシステムとして評価）\n- blockId,blockId,... : 選択ブロック連結サブシステムのEFL（系内順序で抽出）\n\nλ: Source行番号(1始まり)。空欄/0の場合はPrimary Wavelength。"
  },
  "PP1": {
    name: "Front Principal Point (PP1)",
    description: "Front principal point position from the first surface of the selected subsystem",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row (blank=Primary)" },
      { key: "param2", label: "S1", description: "Start Surface" },
      { key: "param3", label: "S2", description: "End Surface" },
      { key: "param4", label: "Mode", description: "blank=Surface range, ZG=Zoom Group" }
    ],
    notes: "開始面 S1 から終了面 S2 までのレンズ群、または指定した Zoom Group の範囲を空気中のサブシステムとして評価し、先頭面を 0 mm としたときの前側主点位置(mm)を返します。\n\n前側主点側は、選択サブシステムを反転した近軸 reverse trace から前側焦点距離を求め、その結果から主点位置を算出します。\n\n指定方法:\n- Surface range: param2=S1, param3=S2, param4=空欄\n- Zoom Group: param2=zoom group名, param4=ZG\n\nλ: Source行番号(1始まり)。空欄/0の場合はPrimary Wavelength。"
  },
  "PP2": {
    name: "Rear Principal Point (PP2)",
    description: "Rear principal point position from the last surface of the selected subsystem",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row (blank=Primary)" },
      { key: "param2", label: "S1", description: "Start Surface" },
      { key: "param3", label: "S2", description: "End Surface" },
      { key: "param4", label: "Mode", description: "blank=Surface range, ZG=Zoom Group" }
    ],
    notes: "開始面 S1 から終了面 S2 までのレンズ群、または指定した Zoom Group の範囲を空気中のサブシステムとして評価し、最終面を 0 mm としたときの後側主点位置(mm)を返します。\n\n指定方法:\n- Surface range: param2=S1, param3=S2, param4=空欄\n- Zoom Group: param2=zoom group名, param4=ZG\n\nλ: Source行番号(1始まり)。空欄/0の場合はPrimary Wavelength。"
  },
  "BFL": {
    name: "Back Focal Length (BFL)",
    description: "Back focal length (System Data)",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row (blank=Primary)" },
      { key: "param2", label: "Axis", description: "blank=Default, X=sagittal/XZ, Y=tangential/YZ" }
    ],
    notes: "System Dataの近軸計算と同じ経路でBFLを返します。\n\nλ: Source行番号(1始まり)。空欄/0の場合はPrimary Wavelength。"
  },
  "EFFL": {
    name: "Effective Focal Length (S1–S2)",
    description: "Effective focal length for a surface range (S1–S2)",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row" },
      { key: "param2", label: "S1", description: "Start Surface" },
      { key: "param3", label: "S2", description: "End Surface" },
      { key: "param4", label: "Axis", description: "blank=Default, X=sagittal/XZ, Y=tangential/YZ" }
    ],
    notes: "開始面から終了面までの有効焦点距離を計算します。面の指定はOptical SystemテーブルのSurface番号（id値）を使用します。\n\nλ: Sourceテーブルの行番号（1始まり）で波長を指定します。例：λ=1でSource1行目の波長、λ=2でSource2行目の波長を使用。\n\nS1（開始面）: Surface番号で指定。S1=0（Object面）の場合、実際のObject面のthickness値を使用します（有限系または無限系）。S1>0（途中の面から開始）の場合、thickness=Infinityの仮想Object面を作成し、無限共役で計算します。\n\nS2（終了面）: Surface番号で指定。省略時は最終面の1つ前が使用されます。"
  },
  "IMD": {
    name: "Image Distance",
    description: "Paraxial image distance (System Data)",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row (blank=Primary)" },
      { key: "param2", label: "Axis", description: "blank=Default, X=sagittal/XZ, Y=tangential/YZ" }
    ],
    notes: "System DataのImage Distanceを返します。\n\nλ: Source行番号(1始まり)。空欄/0の場合はPrimary Wavelength。"
  },
  "OBJD": {
    name: "Object Distance",
    description: "Object distance from Object thickness",
    parameters: [
      { key: "param1", label: "Reserved", description: "Unused" }
    ],
    notes: "Object面のthickness（mm）をそのまま返します。INF/Infinityの場合は評価値として0を返します（NaN回避）。"
  },
  "TSL": {
    name: "Total System Length",
    description: "Sum of all finite thicknesses (System Data)",
    parameters: [
      { key: "param1", label: "Reserved", description: "Unused" }
    ],
    notes: "Optical System表のthicknessを合計した全長(mm)を返します。INF/Infinityは合計に含めません。"
  },
  "BEXP": {
    name: "Exit Pupil Magnification (βexp)",
    description: "Exit pupil magnification (System Data)",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row (blank=Primary)" }
    ],
    notes: "System Dataで使用している射出瞳倍率（βexp）を返します。\n\nλ: Source行番号(1始まり)。空欄/0の場合はPrimary Wavelength。"
  },
  "EXPD": {
    name: "Exit Pupil Diameter (ExPD)",
    description: "Exit pupil diameter in mm (System Data)",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row (blank=Primary)" }
    ],
    notes: "System Dataで表示している射出瞳径(mm)を返します。\n\nλ: Source行番号(1始まり)。空欄/0の場合はPrimary Wavelength。"
  },
  "EXPP": {
    name: "Exit Pupil Position (from Image)",
    description: "Exit pupil position from Image plane (mm)",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row (blank=Primary)" }
    ],
    notes: "System Dataの「Exit Pupil Position: ... (from Image)」と同じ定義（posOrigin - imageDistance）で返します。"
  },
  "HFOV": {
    name: "Maximum half field of view (deg)",
    description: "Maximum angle from the optical axis across enabled fields (deg)",
    parameters: [],
    notes: "有効な視野の最大半画角（°）。無限遠の像高指定では主波長で求めた画角を使います。物体高の指定は対象外です。\nUse REQMATH to multiply ENPD (paraxial) or ENPD_REAL (axial real rays) by HFOV."
  },
  "ENPD": {
    name: "Entrance Pupil Diameter (Paraxial)",
    description: "Paraxial entrance pupil diameter in mm, derived from the stop and pupil magnification.",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row (blank=Primary)" }
    ],
    notes: "絞り径と近軸の瞳倍率から入射瞳径（mm）を求めます。実光線で評価する場合は ENPD_REAL を選択します。\nλ は光源の行番号です。空欄または 0 で主波長を使います。"
  },
  "ENPD_REAL": {
    name: "Entrance Pupil Diameter (Real Rays)",
    description: "Axial Y span at S1 of real rays aimed at the upper and lower stop rims, in mm. Centered system, object at infinity.",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row (blank=Primary)" }
    ],
    notes: "無限遠の軸上平行光を絞りの上下端に照準し、第1面でのY座標の差の絶対値（mm）を求めます。指定視野には依存しません。絞りまでが中心系で、円形の開口を持つ光学系が対象です。遮光や照準失敗は評価不能です。\nλ は光源の行番号です。空欄または 0 で主波長を使います。"
  },
  "ENPP": {
    name: "Entrance Pupil Position",
    description: "Entrance pupil position (mm)",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row (blank=Primary)" }
    ],
    notes: "System Dataで表示している入射瞳位置(mm)を返します。\n\nλ: Source行番号(1始まり)。空欄/0の場合はPrimary Wavelength。"
  },
  "ENPM": {
    name: "Entrance Pupil Magnification",
    description: "Entrance pupil magnification (System Data)",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row (blank=Primary)" }
    ],
    notes: "System Dataで表示している入射瞳倍率を返します。\n\nλ: Source行番号(1始まり)。空欄/0の場合はPrimary Wavelength。"
  },
  "PMAG": {
    name: "Paraxial Magnification",
    description: "Paraxial magnification β (System Data)",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row (blank=Primary)" }
    ],
    notes: "System Dataで表示している近軸倍率βを返します。有限物体ではβ=α[1]/α[final]（h[1]=1, n=1）、無限物体(INF)は0を返します。"
  },
  "FNO_OBJ": {
    name: "Object Space F#",
    description: "Object space F-number (System Data)",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row (blank=Primary)" }
    ],
    notes: "System Dataで表示しているObject Space F#を返します。"
  },
  "FNO_IMG": {
    name: "Image Space F#",
    description: "Image space F-number (System Data)",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row (blank=Primary)" }
    ],
    notes: "System Dataで表示しているImage Space F#を返します。"
  },
  "FNO_WRK": {
    name: "Paraxial Working F#",
    description: "Working F-number (System Data)",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row (blank=Primary)" }
    ],
    notes: "System Dataで表示しているParaxial Working F#を返します。"
  },
  "NA_OBJ": {
    name: "Object Space NA",
    description: "Object space numerical aperture (System Data)",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row (blank=Primary)" }
    ],
    notes: "System Dataで表示しているObject Space NAを返します。"
  },
  "NA_IMG": {
    name: "Image Space NA",
    description: "Image space numerical aperture (System Data)",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row (blank=Primary)" }
    ],
    notes: "System Dataで表示しているImage Space NAを返します。"
  },
  
  // ===== 3rd Order Aberrations (3次収差) =====
  "TOT3_SPH": {
    name: "3rd Order Spherical",
    description: "3rd-order spherical aberration",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row" },
      { key: "param2", label: "Mode", description: "0=Imaging, 1=Afocal" },
      { key: "param3", label: "Scope", description: "blank/0/ALL=Total, or surface id, blockId, A" },
      { key: "param4", label: "Ref FL", description: "Reference Focal Length (0=Auto)" }
    ],
    notes: "Signed coefficient value.\n\nλ: Source row.\nMode: 0=Imaging, 1=Afocal.\nScope: EFL の Blocks と同じく自由入力で指定します。blank / 0 / ALL は全系、surface id はその面、blockId はそのブロック、A のように書くと Zoom Group を評価します。\nReference Focal Length: Normalization scale used for coefficient calculations (0=Auto)."
  },
  "TOT3_COMA": {
    name: "3rd Order Coma",
    description: "3rd-order coma aberration",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row" },
      { key: "param2", label: "Mode", description: "0=Imaging, 1=Afocal" },
      { key: "param3", label: "Scope", description: "blank/0/ALL=Total, or surface id, blockId, A" },
      { key: "param4", label: "Ref FL", description: "Reference Focal Length (0=Auto)" }
    ],
    notes: "Signed coefficient value.\n\nλ: Source row.\nMode: 0=Imaging, 1=Afocal.\nScope: EFL の Blocks と同じく自由入力で指定します。blank / 0 / ALL は全系、surface id はその面、blockId はそのブロック、A のように書くと Zoom Group を評価します。\nReference Focal Length: Normalization scale used for coefficient calculations (0=Auto)."
  },
  "TOT3_ASTI": {
    name: "3rd Order Astigmatism",
    description: "3rd-order astigmatism",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row" },
      { key: "param2", label: "Mode", description: "0=Imaging, 1=Afocal" },
      { key: "param3", label: "Scope", description: "blank/0/ALL=Total, or surface id, blockId, A" },
      { key: "param4", label: "Ref FL", description: "Reference Focal Length (0=Auto)" }
    ],
    notes: "Signed coefficient value.\n\nλ: Source row.\nMode: 0=Imaging, 1=Afocal.\nScope: EFL の Blocks と同じく自由入力で指定します。blank / 0 / ALL は全系、surface id はその面、blockId はそのブロック、A のように書くと Zoom Group を評価します。\nReference Focal Length: Normalization scale used for coefficient calculations (0=Auto)."
  },
  "TOT3_FCUR": {
    name: "3rd Order Field Curvature",
    description: "3rd-order field curvature",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row" },
      { key: "param2", label: "Mode", description: "0=Imaging, 1=Afocal" },
      { key: "param3", label: "Scope", description: "blank/0/ALL=Total, or surface id, blockId, A" },
      { key: "param4", label: "Ref FL", description: "Reference Focal Length (0=Auto)" }
    ],
    notes: "Signed coefficient value.\n\nλ: Source row.\nMode: 0=Imaging, 1=Afocal.\nScope: EFL の Blocks と同じく自由入力で指定します。blank / 0 / ALL は全系、surface id はその面、blockId はそのブロック、A のように書くと Zoom Group を評価します。\nReference Focal Length: Normalization scale used for coefficient calculations (0=Auto)."
  },
  "TOT3_DIST": {
    name: "3rd Order Distortion",
    description: "3rd-order distortion",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row" },
      { key: "param2", label: "Mode", description: "0=Imaging, 1=Afocal" },
      { key: "param3", label: "Scope", description: "blank/0/ALL=Total, or surface id, blockId, A" },
      { key: "param4", label: "Ref FL", description: "Reference Focal Length (0=Auto)" }
    ],
    notes: "Signed coefficient value.\n\nλ: Source row.\nMode: 0=Imaging, 1=Afocal.\nScope: EFL の Blocks と同じく自由入力で指定します。blank / 0 / ALL は全系、surface id はその面、blockId はそのブロック、A のように書くと Zoom Group を評価します。\nReference Focal Length: Normalization scale used for coefficient calculations (0=Auto)."
  },
  "TOT3_PETZ": {
    name: "Petzval Sum",
    description: "Petzval radius (image surface curvature)",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row" },
      { key: "param2", label: "Mode", description: "0=Imaging, 1=Afocal" },
      { key: "param3", label: "Scope", description: "blank/0/ALL=Total, or surface id, blockId, A" },
      { key: "param4", label: "Ref FL", description: "Reference Focal Length (0=Auto)" }
    ],
    notes: "Petzval sum P = Σ(φ/n) across all surfaces in the optical system.\n\nMode: 0=Imaging, 1=Afocal.\nScope: EFL の Blocks と同じく自由入力で指定します。blank / 0 / ALL は全系、surface id はその面、blockId はそのブロック、A のように書くと Zoom Group を評価します。\nReference Focal Length: Used for afocal normalization (0=Auto).\n\nUnit: diopters (1/mm)."
  },
  "TOT_LCA": {
    name: "Longitudinal Chromatic",
    description: "Longitudinal chromatic aberration",
    parameters: [
      { key: "param2", label: "Mode", description: "0=Imaging, 1=Afocal" },
      { key: "param3", label: "Scope", description: "blank/0/ALL=Total, or surface id, blockId, A" },
      { key: "param4", label: "Ref FL", description: "Reference Focal Length (0=Auto)" }
    ],
    notes: "Signed coefficient value.\n\nUses System Data wavelength settings (no λ parameter).\nMode: 0=Imaging, 1=Afocal.\nScope: EFL の Blocks と同じく自由入力で指定します。blank / 0 / ALL は全系、surface id はその面、blockId はそのブロック、A のように書くと Zoom Group を評価します。\nReference Focal Length: Normalization scale used for coefficient calculations (0=Auto).\n\nNote: これは 3rd-order の longitudinal chromatic coefficient です。値がほぼ 0 でも、オフ軸の lateral/magnification chromatic は残り得ます。倍率色収差を抑えたい場合は TOT_TCA か Lateral Chromatic Aberration 解析を併用してください。"
  },
  "TOT_TCA": {
    name: "Transverse Chromatic",
    description: "Transverse chromatic aberration",
    parameters: [
      { key: "param2", label: "Mode", description: "0=Imaging, 1=Afocal" },
      { key: "param3", label: "Scope", description: "blank/0/ALL=Total, or surface id, blockId, A" },
      { key: "param4", label: "Ref FL", description: "Reference Focal Length (0=Auto)" }
    ],
    notes: "Signed coefficient value.\n\nUses System Data wavelength settings (no λ parameter).\nMode: 0=Imaging, 1=Afocal.\nScope: EFL の Blocks と同じく自由入力で指定します。blank / 0 / ALL は全系、surface id はその面、blockId はそのブロック、A のように書くと Zoom Group を評価します。\nReference Focal Length: Normalization scale used for coefficient calculations (0=Auto).\n\nNote: オフ軸の lateral / magnification chromatic を merit で直接抑えるなら、TOT_LCA よりこちらの方が対応づけやすいです。"
  },
  
  // ===== Analysis (解析関連) =====
  "SPOT_SIZE_ANNULAR": {
    name: "Spot Size Annular (µm)",
    description: "Spot size (µm) using Spot Diagram-equivalent sampling, forced to Annular.",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row (1-based, blank=Primary)" },
      { key: "param2", label: "Object idx", description: "Object row (1-based, default 1)" },
      { key: "param3", label: "Metric", description: "'rms' or 'dia' (default 'rms')" },
      { key: "param4", label: "Rays", description: "Ray count (default 101)" },
      { key: "param5", label: "Surface", description: "Target surface (1-based, blank=Image)" }
    ],
    notes: "Spot Diagram と同じ生成経路（eva-spot-diagram.generateSpotDiagram）を使ってスポット点群を生成し、主光線基準でRMS/直径を計算します。\n\nRay pattern は Annular に固定します。Annular ring count は固定で 10。\n\nMetric: 'rms' または 'dia'（入力ゆれ許容: RMS/RMSTotal/R, Dia/Diam/D, Diameter）。\n定義: dia(diameter)=2*max(radius), rms=sqrt(mean(x^2)+mean(y^2))。単位µm。\n\nparam5: Surface番号（1-based）を指定すると、そのSurfaceでSpot Sizeを計算します。空欄の場合はImage面を使用します。"
  },
  "SPOT_SIZE_RECT": {
    name: "Spot Size Rectangle (µm)",
    description: "Spot size (µm) using Spot Diagram-equivalent sampling, forced to Rectangle/Grid.",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row (1-based, blank=Primary)" },
      { key: "param2", label: "Object idx", description: "Object row (1-based, default 1)" },
      { key: "param3", label: "Metric", description: "'rms' or 'dia' (default 'rms')" },
      { key: "param4", label: "Rays", description: "Ray count (default 501)" },
      { key: "param5", label: "Surface", description: "Target surface (1-based, blank=Image)" }
    ],
    notes: "Spot Diagram と同じ生成経路（eva-spot-diagram.generateSpotDiagram）を使ってスポット点群を生成し、主光線基準でRMS/直径を計算します。\n\nRay pattern は Rectangle(Grid) に固定します。\n\nMetric: 'rms' または 'dia'（入力ゆれ許容: RMS/RMSTotal/R, Dia/Diam/D, Diameter）。\n定義: dia(diameter)=2*max(radius), rms=sqrt(mean(x^2)+mean(y^2))。単位µm。\n\nparam5: Surface番号（1-based）を指定すると、そのSurfaceでSpot Sizeを計算します。空欄の場合はImage面を使用します。"
  },
  "LA_RMS_UM": {
    name: "Spherical Aberration RMS (µm)",
    description: "RMS of longitudinal aberration across pupil (µm), computed from the Spherical Aberration Diagram (meridional only).",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row (1-based) or wavelength in µm (blank=Primary)" }
    ],
    notes: "球面収差図（Spherical Aberration Diagram）のメリジオナル光線データから縦収差を集約してRMSを返します。\n\n定義（Option B）:\n- 縦収差 L(r) は図のX軸と同じ（最終面からの焦点位置までの距離, mm）\n- pupil coordinate r は正規化瞳座標（0..1）\n- 面積重み 2r dr で平均 L̄ を計算し、RMS = sqrt(E[(L-L̄)^2])\n- 返り値は µm（= mm * 1000）\n\nパラメータ: λ idx のみ（Sourceテーブル行番号, 1始まり）。空欄/0はPrimary Wavelength。\n\n注: 現状は meridional のみ（片側）で評価します。"
  },
  "SA": {
    name: "Spherical Aberration (LSA, µm)",
    description: "Longitudinal spherical aberration from real rays (meridional), independent from 3rd-order Seidel SA.",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row (1-based) or wavelength in µm (blank=Primary)" }
    ],
    notes: "実光線ベースの縦球面収差（LSA）を返します。\n\n定義:\n- 球面収差図（meridional）の縦収差データを使用\n- paraxial 側（最小 pupil coordinate）と marginal 側（最大 pupil coordinate）の差分 |L_marginal - L_paraxial|\n- 単位は µm（mm × 1000）\n\nこれは Seidel 3次係数（TOT3_SPH）とは別の評価量です。"
  },
  ...diagramDefinitions,
  ...zoneDefinitions,
  ...physicalDefinitions,
  "TA_RMS_UM": {
    name: "Transverse Aberration RMS (µm)",
    description: "Transverse Aberration RMS",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row (1-based, blank=Primary)" },
      { key: "param2", label: "Object idx", description: "Object row (1-based, default 1)" },
      { key: "param3", label: "Component", description: "total | meridional | sagittal (default total)" },
      { key: "param4", label: "Raynum", description: "Ray count (default 51, odd recommended)" }
    ],
    notes: "横収差図（Transverse Aberration）を内部計算し、指定 Source/Object の評価で RMS を返します。\n\n定義:\n- 評価面: Image面\n- Component=total: meridional + sagittal の transverseAberration を合算して RMS = sqrt(mean(T^2))\n- Component=meridional: メリジオナルのみで RMS\n- Component=sagittal: サジタルのみで RMS\n- 単位: µm（計算値 mm を ×1000）"
  },
  "LCA_RMS_UM": {
    name: "Lateral chromatic RMS",
    description: "RMS of lateral chromatic aberration from the LCA analysis curve (d-line excluded).",
    parameters: [
      { key: "param1", label: "Samples", description: "Field sample count for 0..max field (default 21)" }
    ],
    notes: "Lateral Chromatic Aberration 解析と同じ計算経路（runNativeMagnificationChromaticAberration）で得た displacement(mm) を RMS 化して返します。\n\n定義:\n- 対象波長: d-line(0.5876µm)を除く全波長\n- 重み: 一様重み\n- RMS = sqrt(mean(displacement^2))\n- 単位: µm（mm × 1000）\n\nparam1: フィールドサンプル数（2以上、既定21）"
  },
  "CRA_DEG": {
    name: "Chief@Image (deg)",
    description: "Absolute chief ray angle at the image surface relative to the global optical axis (Z), not the object field angle.",
    parameters: [
      { key: "param1", label: "Object idx/id", description: "Object row selector for the target field (blank=1st object)" },
      { key: "param2", label: "λ idx", description: "Source row (1-based) or wavelength in µm (blank=Primary)" }
    ],
    notes: "実光線追跡で、絞り中心を通る主光線を求めて像面まで追跡します。\n\n返り値:\n- 像面到達時の主光線方向と光軸 Z のなす角の絶対値（Chief@Image）\n- Object の Field角とは別の量\n- 単位: deg\n\nparam1 は評価対象の Object 行です。数値 index に加えて object id 文字列も受け付けます。\nparam2 は任意の波長指定です。空欄なら Primary wavelength を使います。"
  },
  "OPD_RMS_WAVES": wavefrontRms(false),
  "OPD_RMS_UM": wavefrontRms(true),
  "ZERN_COEFF": {
    name: "Zernike Coefficient",
    description: "Zernike fit in waves or µm. Use N4 for Noll defocus, or 0 for the coefficient RMS without piston and tilt.",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row (1-based, blank=Primary)" },
      { key: "param2", label: "Object idx", description: "Object row (1-based, default 1)" },
      { key: "param3", label: "Unit", description: "waves | um (default waves)" },
      { key: "param4", label: "Sampling", description: "OPD sampling grid (default 32)" },
      { key: "param5", label: "Index", description: "0 = RMS, N1–N37 = Noll, 1–37 = saved co-opt order" }
    ],
    notes: "OPDの有効点で最大8次までフィットします。欠測点は除外します。\n\n単位は waves または um。番号0はピストン・傾きを除いた全係数の二乗和平方根です。N1〜N37はNoll順です。数字だけの1〜37は従来のco-opt順（各次数で |m| の小さい順、同じ |m| では負、正の順）です。N4も4もデフォーカスです。"
  },
  
  "REAY": {
    name: "Real ray Y (mm)",
    description: "Aim at a normalized point on the physical stop and return the local ray height in mm.",
    parameters: [
      { key: "param1", label: "Surface", description: "Surface number from S1 to the image" },
      { key: "param2", label: "Stop X / R" },
      { key: "param3", label: "Stop Y / R" },
      { key: "param4", label: "Field idx", description: "Object row (1-based, default 1)" },
      { key: "param5", label: "λ idx", description: "Source row (1-based, blank=Primary)" }
    ],
    notes: "物理絞りの中心を (0, 0)、上端を (0, 1)、下端を (0, −1) として実光線を照準し、指定面の局所Y座標を mm で返します。絞りと指定面の両方に到達する必要があります。遮光や照準失敗は評価不能です。"
  },
  // ===== Other Operands (未実装/非表示) =====
  "RSCE": {
    name: "RSCE",
    description: "Ray Surface to Surface Distance",
    parameters: [
      { key: "param1", label: "Start Surf" },
      { key: "param2", label: "End Surf" },
      { key: "param3", label: "Pupil X" },
      { key: "param4", label: "Pupil Y" }
    ],
    notes: "Measures the distance a ray travels between two surfaces. Used for path length constraints."
  },
  "TRAC": {
    name: "TRAC",
    description: "Transverse Ray Aberration",
    parameters: [
      { key: "param1", label: "Surface" },
      { key: "param2", label: "Field" },
      { key: "param3", label: "Pupil X" },
      { key: "param4", label: "Pupil Y" }
    ],
    notes: "Calculates transverse ray aberration at image surface. Essential for aberration correction."
  },
  "DIST": {
    name: "Distortion (%)",
    description: "Distortion at the maximum field (%)",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row (blank=Primary)" }
    ],
    notes: "Returns the signed distortion percentage at the maximum absolute field defined in the Object table. The Requirement wavelength selector chooses the Source row; Primary uses the primary wavelength and All evaluates every configured wavelength. Target 0 for no distortion."
  },
  "COMA": {
    name: "COMA",
    description: "Coma Aberration",
    parameters: [
      { key: "param1", label: "Surface" },
      { key: "param2", label: "Field" },
      { key: "param3", label: "Component (X/Y)" },
      { key: "param4", label: "Reserved" }
    ],
    notes: "Measures coma aberration at specified surface and field. Critical for off-axis performance."
  },
  "SPHA": {
    name: "SPHA",
    description: "Spherical Aberration",
    parameters: [
      { key: "param1", label: "Surface" },
      { key: "param2", label: "Zone Height" },
      { key: "param3", label: "Reserved" },
      { key: "param4", label: "Reserved" }
    ],
    notes: "Controls spherical aberration at specified zone. Essential for on-axis image quality."
  },
  "POPD": {
    name: "POPD",
    description: "Optical Path Difference",
    parameters: [
      { key: "param1", label: "Surface" },
      { key: "param2", label: "Field" },
      { key: "param3", label: "Pupil X" },
      { key: "param4", label: "Pupil Y" }
    ],
    notes: "Measures wavefront OPD at specified pupil coordinate. Target 0 for perfect wavefront."
  },
  "TTHI": {
    name: "TTHI",
    description: "Total Track Thickness",
    parameters: [
      { key: "param1", label: "Start Surf" },
      { key: "param2", label: "End Surf" },
      { key: "param3", label: "Reserved" },
      { key: "param4", label: "Reserved" }
    ],
    notes: "Controls total distance between surfaces. Used for packaging constraints."
  },
  "CVGT": {
    name: "CVGT",
    description: "Curvature Greater Than",
    parameters: [
      { key: "param1", label: "Surface" },
      { key: "param2", label: "Min Radius" },
      { key: "param3", label: "Reserved" },
      { key: "param4", label: "Reserved" }
    ],
    notes: "Ensures surface curvature stays above minimum value. Prevents excessive curvature."
  },
  "CVLT": {
    name: "CVLT",
    description: "Curvature Less Than",
    parameters: [
      { key: "param1", label: "Surface" },
      { key: "param2", label: "Max Radius" },
      { key: "param3", label: "Reserved" },
      { key: "param4", label: "Reserved" }
    ],
    notes: "Ensures surface curvature stays below maximum value. Prevents flat surfaces."
  },
  "MTFT": {
    name: "MTFT",
    description: "MTF Meridional",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row (blank=Primary)" },
      { key: "param2", label: "Field idx", description: "Object row (1-based)" },
      { key: "param4", label: "Freq (lp/mm)", description: "Spatial frequency" },
      { key: "param5", label: "Sampling", description: "Analysis MTF sampling grid" }
    ],
    notes: "Evaluates tangential/meridional Analysis MTF at the selected wavelength, field, frequency, and sampling."
  },
  "MTFS": {
    name: "MTFS",
    description: "MTF Sagittal",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row (blank=Primary)" },
      { key: "param2", label: "Field idx", description: "Object row (1-based)" },
      { key: "param4", label: "Freq (lp/mm)", description: "Spatial frequency" },
      { key: "param5", label: "Sampling", description: "Analysis MTF sampling grid" }
    ],
    notes: "Evaluates sagittal Analysis MTF at the selected wavelength, field, frequency, and sampling."
  },
  "MTFA": {
    name: "MTFA",
    description: "MTF Average",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row (blank=Primary)" },
      { key: "param2", label: "Field idx", description: "Object row (1-based)" },
      { key: "param4", label: "Freq (lp/mm)", description: "Spatial frequency" },
      { key: "param5", label: "Sampling", description: "Analysis MTF sampling grid" }
    ],
    notes: "Evaluates the tangential/sagittal average Analysis MTF at the selected wavelength, field, frequency, and sampling."
  },
  "MTF": {
    name: "MTF",
    description: "Modulation Transfer Function",
    parameters: [
      { key: "param1", label: "λ idx", description: "Source row (blank=Primary)" },
      { key: "param2", label: "Field idx", description: "Object row (1-based)" },
      { key: "param3", label: "MTF Type", description: "MTFT, MTFS, or MTFA" },
      { key: "param4", label: "Freq (lp/mm)", description: "Spatial frequency" },
      { key: "param5", label: "Sampling", description: "Analysis MTF sampling grid" }
    ],
    notes: "Evaluates Analysis MTF at the selected wavelength, field, frequency, and sampling. MTFT is tangential/meridional, MTFS is sagittal, and MTFA is their average."
  },
  "ROUTE_OPL": {
    name: "Route OPL",
    description: "Optical path length of a saved Port route",
    parameters: [
      { key: "param1", label: "Route" },
      { key: "param4", label: "Rays", description: "Spatial ray count (blank=25)" },
      { key: "param5", label: "Spectrum", description: "Spectral samples (blank=1)" }
    ],
    notes: "Traces the saved connection order, including every Exact Sequential Group in Front or Back direction. Unit: mm."
  },
  "ROUTE_OPD": {
    name: "Route OPD",
    description: "Signed measurement minus reference optical path",
    parameters: [
      { key: "param1", label: "Route Set" },
      { key: "param4", label: "Rays", description: "Spatial ray count (blank=25)" },
      { key: "param5", label: "Spectrum", description: "Spectral samples (blank=1)" }
    ],
    notes: "Uses the Measurement and Reference routes saved in the selected Route Set. Unit: mm."
  },
  "ROUTE_CX": {
    name: "Detector centroid X",
    description: "X centroid of a saved route on its Detector",
    parameters: [{ key: "param1", label: "Route" }, { key: "param4", label: "Rays" }, { key: "param5", label: "Spectrum" }],
    notes: "Unit: mm in the Detector local coordinate system. Invalid or missed routes return FAIL."
  },
  "ROUTE_CY": {
    name: "Detector centroid Y",
    description: "Y centroid of a saved route on its Detector",
    parameters: [{ key: "param1", label: "Route" }, { key: "param4", label: "Rays" }, { key: "param5", label: "Spectrum" }],
    notes: "Unit: mm in the Detector local coordinate system. Invalid or missed routes return FAIL."
  },
  "ROUTE_POWER": {
    name: "Detector received power",
    description: "Power received from a saved Port route",
    parameters: [{ key: "param1", label: "Route" }, { key: "param4", label: "Rays" }, { key: "param5", label: "Spectrum" }],
    notes: "Unit: W. Beam Splitter, ND Filter and explicit path loss are included."
  },
  "ROUTE_SPOT": {
    name: "Route spot RMS",
    description: "RMS radius of route intersections on its Detector",
    parameters: [{ key: "param1", label: "Route" }, { key: "param4", label: "Rays" }, { key: "param5", label: "Spectrum" }],
    notes: "Unit: mm. This is traced from the exact physical surface sequences, not a nearest-group PSF approximation."
  },
  "ROUTE_PSF_RMS": {
    name: "Route PSF RMS",
    description: "Detector-plane RMS radius for a saved Port route",
    parameters: [{ key: "param1", label: "Route" }, { key: "param4", label: "Rays" }, { key: "param5", label: "Spectrum" }],
    notes: "Unit: µm. Uses the exact Port-routed detector intersections; invalid or missed routes return FAIL."
  },
  "ROUTE_WFE": {
    name: "Route wavefront RMS",
    description: "Piston/tilt-removed optical path RMS",
    parameters: [{ key: "param1", label: "Route" }, { key: "param4", label: "Rays" }, { key: "param5", label: "Spectrum" }],
    notes: "Unit: µm. Piston and source-pupil tilt are fitted independently for each wavelength before incoherent spectral weighting."
  },
  "ROUTE_STREHL": {
    name: "Route Strehl",
    description: "Maréchal Strehl estimate from the routed wavefront",
    parameters: [{ key: "param1", label: "Route" }, { key: "param4", label: "Rays" }, { key: "param5", label: "Spectrum" }],
    notes: "Dimensionless 0–1 estimate computed from the exact-route wavefront RMS at each sampled wavelength."
  },
  "ROUTE_MTF": {
    name: "Route MTF",
    description: "Detector-plane MTF at a specified spatial frequency",
    parameters: [
      { key: "param1", label: "Route" },
      { key: "param2", label: "Freq (lp/mm)" },
      { key: "param3", label: "Axis", description: "T, S, or A (average)" },
      { key: "param4", label: "Rays" },
      { key: "param5", label: "Spectrum" }
    ],
    notes: "Power-weighted ray-distribution MTF. Spectral lines are combined incoherently; T uses Detector X and S uses Detector Y."
  },
  "ROUTE_VIS": {
    name: "Interference visibility",
    description: "Ideal visibility from measurement/reference received powers",
    parameters: [{ key: "param1", label: "Route Set" }, { key: "param4", label: "Rays" }, { key: "param5", label: "Spectrum" }],
    notes: "Returns 2 sqrt(Pm Pr) / (Pm + Pr). Routes must share one Detector and a coherent source group."
  },
  "EDGE": {
    name: "EDGE",
    description: "Edge Thickness",
    parameters: [
      { key: "param1", label: "Element" },
      { key: "param2", label: "Height" },
      { key: "param3", label: "Direction", description: "X/Y/blank=Radial" }
    ],
    notes: "Controls edge thickness at specified height. Select lens element (Lens, Doublet, Triplet). Supports toric surfaces with X/Y direction. For spherical/aspheric, leave Direction blank for radial calculation. Unit: mm."
  },
  "ALL_EDGE_ELEMENT": {
    name: "All Edge Element",
    description: "All Edge Element",
    parameters: [
      { key: "param1", label: "Mode", description: "MIN or MAX" },
      { key: "param2", label: "Height" },
      { key: "param3", label: "Direction", description: "X/Y/blank=Radial" }
    ],
    notes: "Evaluates edge thickness for all lens elements. Mode=MIN returns the smallest finite edge thickness, so use `>= target` to constrain every element edge from below. Mode=MAX returns the largest finite edge thickness, so use `<= target` to constrain every element edge from above. Supports toric surfaces with X/Y direction. For spherical/aspheric, leave Direction blank for radial calculation. Unit: mm."
  },
  "EDGE_AIR": {
    name: "EDGE_AIR",
    description: "Edge Air Gap",
    parameters: [
      { key: "param1", label: "Gap" },
      { key: "param2", label: "Height" },
      { key: "param3", label: "Direction", description: "X/Y/blank=Radial" }
    ],
    notes: "Evaluates edge air distance between neighboring lens surfaces across the selected gap at specified height. Supports toric surfaces with X/Y direction. For spherical/aspheric, leave Direction blank for radial calculation. Unit: mm."
  },
  "ALL_EDGE_AIR": {
    name: "All Edge Air Gap",
    description: "All Edge Air Gap",
    parameters: [
      { key: "param1", label: "Mode", description: "MIN or MAX" }
    ],
    notes: "Evaluates edge air distances for all gap-like rows. Mode=MIN returns the smallest finite edge air gap, so use `>= target` to constrain every edge air gap from below. Mode=MAX returns the largest finite edge air gap, so use `<= target` to constrain every edge air gap from above."
  },
  "CTCT": {
    name: "CTCT",
    description: "Center Thickness",
    parameters: [
      { key: "param1", label: "Element/Gap" }
    ],
    notes: "Evaluates center thickness of the specified lens element or gap. Select from Lens, Doublet, Triplet, or Gap. Unit: mm."
  },
  "CTGT": {
    name: "CTGT",
    description: "Center Thickness Greater Than",
    parameters: [
      { key: "param1", label: "Surface" },
      { key: "param2", label: "Min Thickness" },
      { key: "param3", label: "Reserved" },
      { key: "param4", label: "Reserved" }
    ],
    notes: "Ensures center thickness stays above minimum. Important for mechanical stability."
  },
  "RADI": {
    name: "Radius",
    description: "Surface Radius",
    parameters: [
      { key: "param1", label: "Surface" }
    ],
    notes: "Returns the absolute radius of the selected surface in mm. Use the requirement operator and target to constrain minimum or maximum radius. INF/flat surfaces evaluate as FAIL."
  },
  "RADI_ALL": {
    name: "All Radius",
    description: "All Surface Radius",
    parameters: [
      { key: "param1", label: "Mode", description: "MIN or MAX" }
    ],
    notes: "Evaluates all real optical surface radii together. Mode=MIN returns the smallest finite absolute radius, so use `>= target` to constrain every surface from below. Mode=MAX returns the largest absolute radius, so use `<= target` to constrain every surface from above. Flat/INF surfaces cause MAX to evaluate as FAIL."
  },
  "SDIST": {
    name: "SDIST",
    description: "Surface distance",
    parameters: [
      { key: "param1", label: "Surface A" },
      { key: "param2", label: "Surface B" }
    ],
    notes: "Returns the signed axial surface distance in mm from Surface A to Surface B by summing finite thickness values from Surface A through the row immediately before Surface B. Object/Image/coordinate rows are ignored. Surface A and Surface B must resolve to real optical surfaces, and A must be before B. Otherwise evaluates as FAIL."
  },
  "GAP": {
    name: "GAP",
    description: "All Gap Thickness",
    parameters: [
      { key: "param1", label: "Mode", description: "MIN or MAX" }
    ],
    notes: "Evaluates all Gap/AirGap thicknesses together. Mode=MIN returns the smallest finite gap thickness, so use `>= target` to constrain all gaps from below. Mode=MAX returns the largest finite gap thickness, so use `<= target` to constrain all gaps from above."
  },
  "THIC": {
    name: "THIC",
    description: "All Thickness",
    parameters: [
      { key: "param1", label: "Mode", description: "MIN or MAX" }
    ],
    notes: "Evaluates all finite thickness values together, excluding Object, Image, coordinate transforms and Gap/AirGap thickness. Mode=MIN returns the smallest finite thickness, and Mode=MAX returns the largest finite thickness. Use `>= target` for lower bounds and `<= target` for upper bounds. INF/Infinity entries are ignored."
  },
  "REQMATH": {
    name: "REQMATH",
    description: "Requirement Current Arithmetic",
    parameters: [
      { key: "param1", label: "Left Req", description: "Referenced requirement row id" },
      { key: "param2", label: "Op", description: "+ - * /" },
      { key: "param3", label: "Right Req", description: "Referenced requirement row id" }
    ],
    notes: "Calculates arithmetic from two existing requirement current values. References are by requirement row id. For safety, REQMATH can only read rows that have already been evaluated above the current row in the same evaluation pass. Self-reference, future-row reference, unresolved reference, or division by zero evaluate as FAIL."
  },
  "GMIN": {
    name: "GMIN",
    description: "Minimum Gap Thickness",
    parameters: [],
    notes: "Returns the minimum finite thickness among all Gap/AirGap entries in mm. Use `>= target` to require every gap to stay above the target thickness. If no finite gaps exist, evaluates as FAIL."
  },
  "GMAX": {
    name: "GMAX",
    description: "Maximum Gap Thickness",
    parameters: [],
    notes: "Returns the maximum finite thickness among all Gap/AirGap entries in mm. Use `<= target` to require every gap to stay below the target thickness. If no finite gaps exist, evaluates as FAIL."
  }
};

// Group the implemented choices without changing saved operand IDs or evaluation order.
export const OPERAND_GROUPS: {ja:string; en:string; keys:string[]}[] = [
  {ja:'焦点・倍率・画角', en:'Focus, magnification and field', keys:[
    'FL','EFL','EFFL','BFL','PP1','PP2','PMAG','HFOV','IMD','OBJD','TSL']},
  {ja:'開口・瞳', en:'Apertures and pupils', keys:[
    'FNO_OBJ','FNO_IMG','FNO_WRK','NA_OBJ','NA_IMG','ENPD','ENPD_REAL','ENPP','ENPM','EXPD','EXPP','BEXP','REAY']},
  {ja:'曲率・厚さ・間隔', en:'Curvature, thickness and spacing', keys:[
    'RADI','RADI_ALL','CTCT','THIC','EDGE','ALL_EDGE_ELEMENT','SDIST','GAP','EDGE_AIR','ALL_EDGE_AIR']},
  {ja:'スポット・波面・MTF', en:'Spot, wavefront and MTF', keys:[
    'SPOT_SIZE_ANNULAR','SPOT_SIZE_RECT','OPD_RMS_WAVES','OPD_RMS_UM','ZERN_COEFF','MTFT','MTFS','MTFA']},
  {ja:'収差・主光線', en:'Aberrations and chief ray', keys:[
    'LA_RMS_UM','SA','TA_RMS_UM','LCA_RMS_UM','DIST','CRA_DEG',...diagramMetrics]},
  {ja:'三次収差・色収差', en:'Third-order and chromatic aberrations', keys:[
    'TOT3_SPH','TOT3_COMA','TOT3_ASTI','TOT3_FCUR','TOT3_DIST','TOT3_PETZ','TOT_LCA','TOT_TCA']},
  {ja:'屈折力・ゾーン', en:'Power and zones', keys:zoneKeys},
  ...physicalGroups,
  {ja:'経路・検出面', en:'Routes and detectors', keys:[
    'ROUTE_OPL','ROUTE_OPD','ROUTE_CX','ROUTE_CY','ROUTE_POWER','ROUTE_SPOT',
    'ROUTE_PSF_RMS','ROUTE_WFE','ROUTE_STREHL','ROUTE_MTF','ROUTE_VIS']},
  {ja:'接続系・干渉', en:'Connected systems and interference', keys:Object.keys(connectedOperandDefinitions)},
  {ja:'評価値の演算', en:'Arithmetic', keys:['REQMATH']},
];
const VISIBLE_OPERANDS_IN_UI = new Set(OPERAND_GROUPS.flatMap(group=>group.keys));

/**
 * Inspector Display Manager
 * Handles the rendering and updating of the operand inspector panel
 */
export class InspectorManager {
  inspectorElement: HTMLElement | null;
  contentElement: HTMLElement | null;

  constructor(inspectorElementId = 'operand-inspector', contentElementId = 'inspector-content') {
    this.inspectorElement = document.getElementById(inspectorElementId);
    this.contentElement = document.getElementById(contentElementId);
    
    if (!this.inspectorElement || !this.contentElement) {
      console.warn('Inspector elements not found in DOM');
    }
  }
  
  /**
   * Show inspector with operand data
   * @param data - Row data from Tabulator
   */
  show(data: any): void {
    if (!this.inspectorElement || !this.contentElement) return;
    
    const operandType = data.operand;
    const definition = OPERAND_DEFINITIONS[operandType];
    
    if (!definition) {
      this.contentElement.innerHTML = `
        <div class="inspector-row">
          <strong>Unknown Evaluation Function:</strong> ${operandType}
        </div>
      `;
      this.inspectorElement.style.display = 'block';
      return;
    }
    
    // Build inspector HTML
    let html = `
      <div class="inspector-row">
        <strong>Evaluation Function:</strong> ${definition.name}
      </div>
      <div class="inspector-row">
        <strong>Description:</strong> ${definition.description}
      </div>
      <div class="inspector-row">
        <strong>Context Role:</strong> ${data.contextRole || 'Unassigned'}
      </div>
    `;
    
    // Add parameter rows with descriptions
    definition.parameters.forEach((param: any) => {
      const value = data[param.key] !== undefined ? data[param.key] : '-';
      const description = param.description ? ` (${param.description})` : '';
      html += `
        <div class="inspector-row" style="padding-left: 20px;">
          <strong>${param.label}${description}:</strong> ${value}
        </div>
      `;
    });
    
    // Add target and weight
    html += `
      <div class="inspector-row">
        <strong>Target:</strong> ${data.target !== undefined ? data.target : '-'}
      </div>
      <div class="inspector-row">
        <strong>Weight:</strong> ${data.weight !== undefined ? data.weight : '-'}
      </div>
    `;
    
    // Add current value if available
    if (data.value !== undefined && data.value !== '') {
      html += `
        <div class="inspector-row">
          <strong>Current Value:</strong> ${data.value}
        </div>
      `;
    }
    
    // Add notes
    if (definition.notes) {
      html += `
        <div class="inspector-row">
          <div class="inspector-note">${definition.notes}</div>
        </div>
      `;
    }
    
    this.contentElement.innerHTML = html;
    this.inspectorElement.style.display = 'block';

    // Optional interactive helpers
    try {
      this._installEflBlockPickerIfNeeded(data);
    } catch (_) {}
    try {
      this._installPrincipalPointZoomGroupPickerIfNeeded(data);
    } catch (_) {}
    try {
      this._installPortRoutePickerIfNeeded(data);
    } catch (_) {}
  }

  _installPortRoutePickerIfNeeded(data: any): void {
    const operandType = String(data?.operand ?? '').trim().toUpperCase();
    const routeOperands = new Set(['ROUTE_OPL', 'ROUTE_CX', 'ROUTE_CY', 'ROUTE_POWER', 'ROUTE_SPOT', 'ROUTE_PSF_RMS', 'ROUTE_WFE', 'ROUTE_STREHL', 'ROUTE_MTF']);
    const routeSetOperands = new Set(['ROUTE_OPD', 'ROUTE_VIS']);
    if (!routeOperands.has(operandType) && !routeSetOperands.has(operandType)) return;
    const rowId = data?.id;
    if (rowId === undefined || rowId === null) return;
    const system = tryLoadSystemConfigurations();
    const configurations = Array.isArray(system?.configurations) ? system.configurations : [];
    const hint = String(data?.configId ?? system?.activeConfigId ?? '').trim();
    const config = configurations.find((entry: any) => String(entry?.id) === hint)
      ?? configurations.find((entry: any) => String(entry?.name ?? '').trim() === hint)
      ?? configurations.find((entry: any) => String(entry?.id) === String(system?.activeConfigId ?? ''))
      ?? configurations[0];
    if (!config) return;
    const entries = routeOperands.has(operandType)
      ? (Array.isArray(config.portRoutes) ? config.portRoutes : []).map((route: any) => ({
          id: String(route?.id ?? ''),
          label: `${String(route?.label ?? route?.id ?? 'Route')} → ${String(route?.detectorId ?? 'Detector')}`,
        }))
      : (Array.isArray(config.routeSets) ? config.routeSets : []).map((set: any) => ({
          id: String(set?.id ?? ''),
          label: `${String(set?.label ?? set?.id ?? 'Route Set')} · ${String(set?.measurementRouteId ?? '—')} / ${String(set?.referenceRouteId ?? '—')}`,
        }));
    const validEntries = entries.filter((entry: any) => entry.id);
    if (validEntries.length === 0) {
      this._appendInspectorHtml(`<div class="inspector-row"><strong>${routeOperands.has(operandType) ? 'Route' : 'Route Set'}:</strong> (create one in Design Intents → Optical routes)</div>`);
      return;
    }
    const wrapper = document.createElement('div');
    wrapper.className = 'inspector-row';
    const label = document.createElement('strong');
    label.textContent = `${routeOperands.has(operandType) ? 'Route' : 'Route Set'}: `;
    const select = document.createElement('select');
    select.style.cssText = 'min-width:220px;padding:4px 6px;margin-left:6px;';
    for (const entry of validEntries) {
      const option = document.createElement('option');
      option.value = entry.id;
      option.textContent = entry.label;
      option.selected = entry.id === String(data?.param1 ?? '');
      select.appendChild(option);
    }
    wrapper.append(label, select);
    this.contentElement?.appendChild(wrapper);

    const appendSelect = (labelText: string, value: string, options: Array<{ value: string; label: string }>, key: string) => {
      const row = document.createElement('div');
      row.className = 'inspector-row';
      const rowLabel = document.createElement('strong');
      rowLabel.textContent = `${labelText}: `;
      const control = document.createElement('select');
      control.style.cssText = 'min-width:220px;padding:4px 6px;margin-left:6px;';
      for (const entry of options) {
        const option = document.createElement('option');
        option.value = entry.value;
        option.textContent = entry.label;
        option.selected = entry.value === value;
        control.appendChild(option);
      }
      row.append(rowLabel, control);
      this.contentElement?.appendChild(row);
      control.addEventListener('change', () => {
        try {
          const editor = w.systemRequirementsEditor;
          editor?.table?.updateData?.([{ id: rowId, [key]: control.value }]);
          editor?.saveToStorage?.();
          editor?.scheduleEvaluateAndUpdate?.();
        } catch (_) {}
      });
    };
    const objectRows = Array.isArray(config.object) ? config.object : [];
    if (objectRows.length > 0) {
      appendSelect('Field', String(data?.routeFieldIndex ?? '0'), objectRows.map((field: any, index: number) => ({
        value: String(index),
        label: `${index + 1}: X ${Number(field?.xHeightAngle ?? field?.xFieldAngle ?? field?.xAngle ?? field?.x ?? 0) || 0}, Y ${Number(field?.yHeightAngle ?? field?.yFieldAngle ?? field?.yAngle ?? field?.fieldAngle ?? field?.y ?? 0) || 0}`,
      })), 'routeFieldIndex');
    }
    const sourceBlock = (Array.isArray(config.opticalSurfaces) ? config.opticalSurfaces : []).find((block: any) => block?.type === 'FrequencyCombSource' || block?.type === 'BroadbandSource');
    const sourceParameters = sourceBlock?.parameters ?? {};
    const sourceCount = Math.max(1, Math.min(129, Math.round(Number(sourceParameters.lineCount ?? sourceParameters.spectralSamples ?? 1) || 1)));
    appendSelect('Spectrum', String(data?.routeSpectrumIndex ?? ''), [
      { value: '', label: 'All sampled wavelengths / comb lines' },
      ...Array.from({ length: sourceCount }, (_, index) => ({ value: String(index), label: `${sourceBlock?.type === 'FrequencyCombSource' ? 'Comb line' : 'Wavelength'} ${index + 1}` })),
    ], 'routeSpectrumIndex');
    if (!String(data?.param1 ?? '') && select.value) {
      try { w.systemRequirementsEditor?.table?.updateData?.([{ id: rowId, param1: select.value }]); } catch (_) {}
    }
    select.addEventListener('change', () => {
      try {
        const editor = w.systemRequirementsEditor;
        editor?.table?.updateData?.([{ id: rowId, param1: select.value }]);
        editor?.saveToStorage?.();
        editor?.scheduleEvaluateAndUpdate?.();
      } catch (_) {}
    });
  }

  _installEflBlockPickerIfNeeded(data: any): void {
    const operandType = data?.operand;
    if (operandType !== 'EFL') return;

    const rowId = data?.id;
    if (rowId === undefined || rowId === null) return;

    const blocks = this._getBlocksForConfigHint(data?.configId);
    if (!Array.isArray(blocks) || blocks.length === 0) {
      this._appendInspectorHtml(`
        <div class="inspector-row">
          <strong>Blocks:</strong> (no blocks available)
        </div>
      `);
      return;
    }

    const displayLabelById = (() => {
      const labelById = new Map();
      try {
        const counts = new Map();
        for (const b of blocks || []) {
          if (!b || typeof b !== 'object') continue;
          const id = String(b.id ?? '').trim();
          if (!id) continue;
          const tRaw = String(b.name ?? '').trim();
          if (!tRaw) continue;
          if (tRaw === 'ObjectSurface' || tRaw === 'ImageSurface') {
            labelById.set(id, tRaw);
            continue;
          }
          const baseType = (tRaw === 'PositiveLens') ? 'Lens' : tRaw;
          const next = (counts.get(baseType) || 0) + 1;
          counts.set(baseType, next);
          labelById.set(id, `${baseType}-${next}`);
        }
      } catch (_) {}
      return labelById;
    })();

    const selRaw = (data?.param2 !== undefined && data?.param2 !== null) ? String(data.param2).trim() : '';
    const explicitAll = (!selRaw || /^all$/i.test(selRaw) || /^full$/i.test(selRaw));
    const selectedIds = new Set(
      explicitAll
        ? blocks.map((b: any) => String(b?.id ?? '').trim()).filter(Boolean)
        : selRaw.split(/[,\s]+/).map(s => String(s).trim()).filter(Boolean)
    );

    const listId = `coopt-efl-block-picker-${String(rowId)}`;
    const allId = `${listId}-all`;

    const blockItems = blocks
      .map((b: any, idx: number) => {
        const bid = String(b?.id ?? '').trim();
        if (!bid) return '';
        const btype = String(b?.name ?? '').trim();
        const checked = selectedIds.has(bid) ? 'checked' : '';
        const cid = `${listId}-b-${idx}`;
        const disp = displayLabelById.get(bid) || bid;
        const label = btype ? `${disp} (${btype})` : disp;
        return `
          <label style="display:flex; gap:8px; align-items:center; padding:2px 0;">
            <input type="checkbox" id="${cid}" data-block-id="${bid}" ${checked} />
            <span>${label}</span>
          </label>
        `;
      })
      .filter(Boolean)
      .join('');

    const allChecked = selectedIds.size >= blocks.filter((b: any) => String(b?.id ?? '').trim()).length;

    this._appendInspectorHtml(`
      <div class="inspector-row">
        <strong>Blocks:</strong>
        <div id="${listId}" style="margin-top:6px; padding:6px 8px; border:1px solid #ddd; border-radius:4px; background:#fafafa;">
          <label style="display:flex; gap:8px; align-items:center; padding:2px 0; font-weight:600;">
            <input type="checkbox" id="${allId}" ${allChecked ? 'checked' : ''} />
            <span>ALL</span>
          </label>
          <div style="margin-top:6px; max-height:180px; overflow:auto;">
            ${blockItems}
          </div>
          <div style="margin-top:6px; color:#666; font-size:12px;">Selected blockId(s) are written to param2.</div>
        </div>
      </div>
    `);

    const root = this.contentElement!.querySelector(`#${CSS.escape(listId)}`);
    if (!root) return;

    const setParam2 = (nextVal: string) => {
      try {
        const sre = w.systemRequirementsEditor;
        if (!sre || !sre.table || typeof sre.table.updateData !== 'function') return;
        sre.table.updateData([{ id: rowId, param2: nextVal }]);
        if (typeof sre.saveToStorage === 'function') sre.saveToStorage();
        if (typeof sre.scheduleEvaluateAndUpdate === 'function') sre.scheduleEvaluateAndUpdate();
      } catch (_) {}
    };

    const computeSelection = (): string => {
      const checked = Array.from(root.querySelectorAll('input[type="checkbox"][data-block-id]'))
        .filter((el): el is HTMLInputElement => el && (el as HTMLInputElement).checked)
        .map(el => String(el.getAttribute('data-block-id') || '').trim())
        .filter(Boolean);

      // If none selected, treat as ALL (full system) to avoid empty/ambiguous state.
      if (checked.length === 0) return 'ALL';

      const allIds = blocks.map((b: any) => String(b?.id ?? '').trim()).filter(Boolean);
      const allSelected = checked.length >= allIds.length;
      return allSelected ? 'ALL' : checked.join(',');
    };

    const allBox = root.querySelector(`#${CSS.escape(allId)}`) as HTMLInputElement | null;
    if (allBox) {
      allBox.addEventListener('change', () => {
        const wantAll = !!allBox.checked;
        for (const el of root.querySelectorAll('input[type="checkbox"][data-block-id]')) {
          (el as HTMLInputElement).checked = wantAll;
        }
        setParam2('ALL');
      });
    }

    for (const el of root.querySelectorAll('input[type="checkbox"][data-block-id]')) {
      el.addEventListener('change', () => {
        const next = computeSelection();
        // Sync ALL checkbox
        try {
          if (allBox) allBox.checked = /^all$/i.test(String(next));
        } catch (_) {}
        setParam2(next);
      });
    }
  }

  _appendInspectorHtml(fragmentHtml: string): void {
    if (!this.contentElement) return;
    const div = document.createElement('div');
    div.innerHTML = String(fragmentHtml || '');
    while (div.firstChild) {
      this.contentElement.appendChild(div.firstChild);
    }
  }

  _installPrincipalPointZoomGroupPickerIfNeeded(data: any): void {
    const operandType = data?.operand;
    if (operandType !== 'PP1' && operandType !== 'PP2') return;

    const rowId = data?.id;
    if (rowId === undefined || rowId === null) return;

    const blocks = this._getBlocksForConfigHint(data?.configId);
    if (!Array.isArray(blocks) || blocks.length === 0) return;

    const zoomGroups = Array.from(new Set(
      blocks
        .map((b: any) => String(b?.parameters?.zoomGroup ?? '').trim())
        .filter(Boolean)
    ));
    if (zoomGroups.length === 0) return;

    const modeRaw = String(data?.param4 ?? '').trim().toUpperCase();
    const currentGroup = modeRaw === 'ZG' ? String(data?.param2 ?? '').trim() : '';
    const selectId = `coopt-pp-zoom-group-${String(rowId)}`;

    const options = [
      `<option value="">Use S1 / S2</option>`,
      ...zoomGroups.map((group) => {
        const selected = currentGroup === group ? 'selected' : '';
        return `<option value="${group}" ${selected}>${group}</option>`;
      })
    ].join('');

    this._appendInspectorHtml(`
      <div class="inspector-row">
        <strong>Zoom Group:</strong>
        <div style="margin-top:6px;">
          <select id="${selectId}" style="min-width:180px; padding:4px 6px;">
            ${options}
          </select>
          <div style="margin-top:6px; color:#666; font-size:12px;">Selecting a zoom group writes group name to param2 and sets param4=ZG. "Use S1 / S2" switches back to surface-range input.</div>
        </div>
      </div>
    `);

    const select = this.contentElement?.querySelector(`#${CSS.escape(selectId)}`) as HTMLSelectElement | null;
    if (!select) return;

    select.addEventListener('change', () => {
      try {
        const sre = w.systemRequirementsEditor;
        if (!sre || !sre.table || typeof sre.table.updateData !== 'function') return;
        const selected = String(select.value ?? '').trim();
        if (selected) {
          sre.table.updateData([{ id: rowId, param2: selected, param3: '', param4: 'ZG' }]);
        } else {
          sre.table.updateData([{ id: rowId, param2: '', param3: '', param4: '' }]);
        }
        if (typeof sre.saveToStorage === 'function') sre.saveToStorage();
        if (typeof sre.scheduleEvaluateAndUpdate === 'function') sre.scheduleEvaluateAndUpdate();
      } catch (_) {}
    });
  }

  _getBlocksForConfigHint(configIdHint: any): any[] {
    try {
      let sys = null;
      try {
        if (typeof w.loadSystemConfigurationsFromTableConfig === 'function') {
          sys = w.loadSystemConfigurationsFromTableConfig();
        } else if (typeof w.ConfigurationManager !== 'undefined' && typeof w.ConfigurationManager.loadSystemConfigurations === 'function') {
          sys = w.ConfigurationManager.loadSystemConfigurations();
        } else if (typeof w.loadSystemConfigurations === 'function') {
          sys = w.loadSystemConfigurations();
        }
      } catch (_) {
        sys = null;
      }
      if (!sys) {
        sys = tryLoadSystemConfigurations();
      }
      const configs = Array.isArray(sys?.configurations) ? sys.configurations : [];
      const activeId = (sys?.activeConfigId !== undefined && sys?.activeConfigId !== null) ? String(sys.activeConfigId) : '';

      const hintRaw = (configIdHint === undefined || configIdHint === null) ? '' : String(configIdHint).trim();
      let cfg = null;

      if (hintRaw) {
        cfg = configs.find((c: any) => c && String(c.id) === hintRaw) || configs.find((c: any) => c && String(c.name).trim() === hintRaw) || null;
      }
      if (!cfg && activeId) {
        cfg = configs.find((c: any) => c && String(c.id) === activeId) || null;
      }
      if (!cfg) cfg = configs[0] || null;

      const blocks = cfg?.opticalSubsystems;
      return Array.isArray(blocks) ? blocks : [];
    } catch (_) {
      return [];
    }
  }
  
  /**
   * Hide inspector panel
   */
  hide(): void {
    if (this.inspectorElement) {
      this.inspectorElement.style.display = 'none';
    }
  }
  
  /**
   * Update inspector with new data
   * @param data - Updated row data
   */
  update(data: any): void {
    if (this.inspectorElement && this.inspectorElement.style.display === 'block') {
      this.show(data);
    }
  }
  
  /**
   * Get list of available operand types
   * @returns Array of operand type names
   */
  static getAvailableOperands(): string[] {
    return Object.keys(OPERAND_DEFINITIONS).filter((k) => VISIBLE_OPERANDS_IN_UI.has(k));
  }
  
  /**
   * Get definition for specific operand type
   * @param operandType - Operand type name
   * @returns Operand definition or null if not found
   */
  static getOperandDefinition(operandType: string): any | null {
    return OPERAND_DEFINITIONS[operandType] || null;
  }
  
  /**
   * Add new operand definition dynamically
   * @param type - Operand type name
   * @param definition - Operand definition object
   */
  static addOperandDefinition(type: string, definition: any): boolean {
    if (!definition.name || !definition.description || !definition.parameters) {
      console.error('Invalid operand definition format');
      return false;
    }
    
    OPERAND_DEFINITIONS[type] = definition;
    console.log(`✅ Added operand definition: ${type}`);
    return true;
  }
  
  /**
   * Validate operand data against definition
   * @param operandType - Operand type name
   * @param data - Row data to validate
   * @returns Validation result with isValid and errors
   */
  static validateOperandData(operandType: string, data: any): { isValid: boolean; errors: string[] } {
    const definition = OPERAND_DEFINITIONS[operandType];
    
    if (!definition) {
      return {
        isValid: false,
        errors: [`Unknown operand type: ${operandType}`]
      };
    }
    
    const errors: string[] = [];
    
    // Check required fields
    if (data.target === undefined || data.target === '') {
      errors.push('Target value is required');
    }
    
    if (data.weight === undefined || data.weight === '') {
      errors.push('Weight value is required');
    }
    
    return {
      isValid: errors.length === 0,
      errors
    };
  }
}

// Export for console access
if (typeof window !== 'undefined') {
  w.InspectorManager = InspectorManager;
  w.OPERAND_DEFINITIONS = OPERAND_DEFINITIONS;
}
