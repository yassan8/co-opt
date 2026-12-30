import { DiscreteGroups } from './DiscreteGroups';
import { LensConstraints } from './LensConstraints';
import { opdSourceName } from '../../app/OpdReference';
import { useLabel } from './SurfaceControls';
import {isZoneMetric,isAnnulus} from '../../../data/zone-operands';
import {isPhysicalMetric,isInterfaceMetric} from '../../../data/physical-operands';
import { zernikeOptions } from '../../analysis/zernike-terms';
import { ParaxialEstimate, usesVertexPower } from './ParaxialEstimate';
import {SurfaceSession} from '../../app/SurfaceSession';
import { isDiagramMetric } from '../../../data/curve-operand-definitions';
import { PhoneRequirements,PhoneField } from './PhoneRequirements';
import { usePhoneLayout } from '../../app/PhoneLayout';
import { allWaves, canCombine, getScopeParamKey, type ConditionValue, type ConditionResult } from '../../../ui/editors/requirement-scope';
import { displayRms, requirementRole } from '../../../optimization/sqp-spot-objective';
import { useVisibleRequirements } from '../../app/optimizer-lens-preview';
import { operandNamesJa } from '../../shared/operand-names-ja';
import { analysisChoice, getUiLanguage, uiText } from '../../shared/ui-language';
import { useEffect, useRef, useState } from 'react';
import { LensSheet, SheetOptions, type SheetCell, type SheetEdit } from './LensSheet';
import { InspectorManager, OPERAND_DEFINITIONS, OPERAND_GROUPS } from '../../../ui/editors/merit-function-inspector';
import { connectedRequirementOptions } from '../../../ui/editors/connected-requirement-options';
import { DigitAudit } from './DigitAudit';
import { EdgeDetails } from './EdgeDetails';
import { PhaseDetails } from './PhaseDetails';
import { isConnectedOperand, isPhaseOperand } from '../../../data/connected-operand-definitions';

type RequirementRow = Record<string, any>;
type SelectOption = { value: string; label: string };
const REQUIREMENT_OPERAND_KEYS = InspectorManager.getAvailableOperands();
const operandChoices = (language:'ja'|'en') => OPERAND_GROUPS.map(group=>({
  label:group[language], values:group.keys.filter(key=>REQUIREMENT_OPERAND_KEYS.includes(key)),
})).filter(group=>group.values.length);
const operandLists = {ja:operandChoices('ja'), en:operandChoices('en')};
const cloneRows = (rows: any): RequirementRow[] => {
  try { return JSON.parse(JSON.stringify(Array.isArray(rows) ? rows : [])); } catch (_) { return []; }
};

const formatValue = (value: any, operand?: any): string => {
  if (value === null || value === undefined || value === '') return '';
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return String(value);
  // Preserve the distinction between a small residual and a satisfied constraint.
  const formatted = numeric !== 0 && Math.abs(numeric) < 5e-7
    ? numeric.toExponential(3) : numeric.toFixed(6);
  return String(operand ?? '').trim().toUpperCase() === 'DIST' ? `${formatted}%` : formatted;
};

function obstruction(cell?: ConditionValue) {
  if (cell?.failure) return cell.failure;
  if (!cell?.blockedAt) return;
  const {blockedAt,field,wave} = cell;
  return getUiLanguage()==='ja'
    ? '視野 '+field+'・波長 '+wave+' の主光線が '+blockedAt+' で遮られています。開口を確認してください。'
    : 'Chief ray blocked at '+blockedAt+' for field '+field+', wavelength '+wave+'. Check the aperture.';
}

function statusLabel(value:unknown):string {
  const status=String(value??'');
  if(status==='Pending') return uiText('Recalculation pending');
  if(getUiLanguage()==='ja'){
    if(status==='OK') return '適合';
    if(status==='NG') return '不適合';
  }
  return status;
}

const operandLabel = (key: string): string => {
  if(getUiLanguage()==='ja' && operandNamesJa[key]) return operandNamesJa[key];
  const overrides: Record<string, string> = {
    EDGE: 'Edge Thickness', ALL_EDGE_ELEMENT: 'All Edge Element', EDGE_AIR: 'Edge Air Gap',
    ALL_EDGE_AIR: 'All Edge Air Gap', CTCT: 'Center Thickness',
    CRA_DEG: 'Chief@Image (deg)', GAP: 'Gap Thickness', THIC: 'All Thickness',
    SDIST: 'Surface distance', REQMATH: 'Req Arithmetic'
  };
  return uiText(overrides[key] || String(OPERAND_DEFINITIONS[key]?.name || key));
};



const getOpticalRows = (configId: any): any[] => {
  try {
    const rows = (window as any).meritFunctionEditor?.getOpticalSystemDataByConfigId?.(configId);
    return Array.isArray(rows) ? rows : [];
  } catch (_) { return []; }
};

const isSelectableSurface = (row: any, includeImage = false): boolean => {
  const type = String(row?.['object type'] ?? row?.object ?? row?.surfType ?? '').trim().toLowerCase();
  return !!row && type !== 'object' && (includeImage || type !== 'image') && type !== 'gap'
    && type !== 'ct' && !type.includes('coordinate') && !type.includes('coordtrans');
};

const getSurfaceOptions = (row: RequirementRow, includeTotal = false, includeImage = false): SelectOption[] => {
  const options = includeTotal ? [{ value: '0', label: '0: Total' }] : [];
  getOpticalRows(row.configId).forEach((surface, index) => {
    if (!isSelectableSurface(surface, includeImage)) return;
    const value = String(surface?.id ?? index + 1);
    const type = String(surface?.['object type'] ?? surface?.object ?? surface?.surfType ?? '').trim().toLowerCase();
    const label = surface?.comment || surface?.label || (type === 'image' ? uiText('Image') : uiText('Surface')+' '+value);
    options.push({ value, label: `${value}: ${String(label)}` });
  });
  return options;
};

const getSubsystems = (configId: any): any[] => {
  try {
    const blocks = (window as any).systemRequirementsEditor?._getSubsystemsForConfigHint?.(configId);
    return Array.isArray(blocks) ? blocks : [];
  } catch (_) { return []; }
};

const getSystemLabel = (block: any, index: number): string => {
  return String(block?.name ?? block?.id ?? index + 1);
};

const getElementAndGapOptions = (row: RequirementRow, kind: 'elements' | 'gaps' | 'both'): SelectOption[] => {
  const opticalRows = getOpticalRows(row.configId);
  const options: Array<SelectOption & { kind: 'element' | 'gap' }> = [];
  let lensCount = 0;
  let gapCount = 0;
  let index = 0;
  while (index < opticalRows.length) {
    const surface = opticalRows[index];
    const type = String(surface?.['object type'] ?? surface?.object ?? surface?.surfType ?? '').trim().toLowerCase();
    const material = String(surface?.material ?? '').trim().toLowerCase();
    const isExcluded = type === 'object' || type === 'image' || type === 'ct' || type.includes('coordinate') || type.includes('coordtrans');
    if (isExcluded) { index++; continue; }
    const isGlass = !!material && material !== 'air';
    const hasGapThickness = surface?.__cooptGapThickness !== undefined && surface?.__cooptGapThickness !== null && String(surface.__cooptGapThickness).trim() !== '';
    const isGap = type === 'gap' || type.includes('gap') || type === 'stop' || type === 'sto' || hasGapThickness
      || (!isGlass && Number.isFinite(Number(surface?.thickness)) && Math.abs(Number(surface.thickness)) > 1e-12);
    if (isGap) {
      gapCount++;
      options.push({ value: String(surface?.id ?? index + 1), label: uiText('Gap')+' '+gapCount, kind: 'gap' });
      index++;
      continue;
    }
    if (!isGlass) { index++; continue; }
    let consecutive = 1;
    while (index + consecutive < opticalRows.length) {
      const next = opticalRows[index + consecutive];
      const nextType = String(next?.['object type'] ?? next?.object ?? next?.surfType ?? '').trim().toLowerCase();
      const nextMaterial = String(next?.material ?? '').trim().toLowerCase();
      if (nextType === 'image' || nextType === 'stop' || nextType === 'sto' || !nextMaterial || nextMaterial === 'air') break;
      consecutive++;
    }
    lensCount++;
    const group = consecutive === 2 ? uiText('Doublet')+' '+lensCount : consecutive >= 3 ? uiText('Triplet')+' '+lensCount : uiText('Lens')+' '+lensCount;
    for (let offset = 0; offset < consecutive; offset++) {
      const member = opticalRows[index + offset];
      options.push({
        value: String(member?.id ?? index + offset + 1),
        label: consecutive > 1 ? `${group}_${uiText('Lens')}${offset + 1}` : group,
        kind: 'element'
      });
    }
    index += consecutive;
  }
  return options.filter((option) => kind === 'both' || (kind === 'elements' ? option.kind === 'element' : option.kind === 'gap'));
};

const getHeightOptions = (row: RequirementRow): SelectOption[] | null => {
  const opticalRows = getOpticalRows(row.configId);
  const selectedId = String(row.param1 ?? '').trim();
  const selected = selectedId
    ? opticalRows.find((surface, index) => String(surface?.id ?? index + 1) === selectedId)
    : null;
  const selectedSemidia = Number(selected?.semidia);
  const availableSemidias = opticalRows.map((surface) => Number(surface?.semidia)).filter((value) => Number.isFinite(value) && value > 0);
  const semidia = Number.isFinite(selectedSemidia) && selectedSemidia > 0
    ? selectedSemidia
    : (availableSemidias.length > 0 ? Math.min(...availableSemidias) : NaN);
  if (!Number.isFinite(semidia) || semidia <= 0) return null;
  return [100, 95, 90, 85, 80, 70].map((percent) => ({
    value: String(semidia * percent / 100),
    label: `${(semidia * percent / 100).toFixed(2)} mm (${percent}%)`
  }));
};

const powerFaces = (row: RequirementRow) => {
  const lens = row.operand === 'LENS_DPTR' || row.param2 === 'lens';
  return getOpticalRows(row.configId).slice(1, -1).flatMap((s, i, faces)=>{
    if (lens && (i+1>=faces.length || /^(AIR|MIRROR|STOP|NULL|)$/i.test(String(s.material??'').trim()))) return [];
    return [{value:String(i+1),label:'S'+(i+1)+(lens?' – S'+(i+2):'')+(s?.comment?' · '+s.comment:'')}];
  });
};

const getOperandDefaults = (operand: string, row: RequirementRow): RequirementRow => {
  if (['MTFT', 'MTFS', 'MTFA'].includes(operand)) return { param1: '', param2: '1', param3: '', param4: '10', param5: '32' };
  if (operand==='PHASE_DIFF')return {param1:'',param2:'550',param3:'',param4:'0',param5:'0'};
  if (operand==='PHASE_PV'||operand==='PHASE_RMS')return {param1:'',param2:'500',param3:'600',param4:'101',param5:'0'};
  if (isPhysicalMetric(operand)) {
    const face=isInterfaceMetric(operand);
    const i=face?getOpticalRows(row.configId).findIndex((s:any,i:number)=>i>0&&
      (operand.startsWith('DOE_')?s?.physical?.diffraction:s?.physical?.film)):0;
    return {param1:'',param2:face?'0':'',param3:face?String(i>0?i:1):'',param4:'',param5:'',
      wavelengthScope:'PRIMARY',fieldScope:'DEFAULT'};
  }
  if (isZoneMetric(operand) && !isAnnulus(operand)) return {
    param1:'',param2:'',param3:operand==='LENS_DPTR'?powerFaces({...row,operand})[0]?.value??'1':'',
    param4:'',param5:'',wavelengthScope:'PRIMARY',fieldScope:'DEFAULT'
  };
  if (isZoneMetric(operand)) return {param1:'',param2:'surface',param3:'1',param4:'0',param5:'',wavelengthScope:'PRIMARY'};
  if (isDiagramMetric(operand)) return {param1:'',param2:'',param3:'0.5',param4:'',param5:''};
  if (operand === 'TA_RMS_UM') return { param1: '', param2: '1', param3: '', param4: '' };
  if (operand === 'OPD_RMS_WAVES' || operand === 'OPD_RMS_UM') return { param1: '', param2: '1', param3: '', param4: '' };
  if (operand === 'ZERN_COEFF') return { param1: '', param2: '1', param3: '', param4: '', param5: '0' };
  if (operand === 'ENPD' || operand === 'ENPD_REAL')
    return {param1:'',param2:'',param3:'',param4:'',param5:'',fieldScope:'DEFAULT',wavelengthScope:'PRIMARY'};
  if (operand === 'REAY') return {param1:'1',param2:'0',param3:'1',param4:'1',param5:'',fieldScope:'1',wavelengthScope:'PRIMARY'};
  if (operand === 'CRA_DEG') return { param1: '1', param2: '', param3: '', param4: '', param5: '' };
  if (operand === 'SDIST') {
    const surfaces = getSurfaceOptions(row, false, true);
    return {
      param1: surfaces[0]?.value ?? '',
      param2: surfaces[1]?.value ?? surfaces[0]?.value ?? '',
      param3: '', param4: '', param5: ''
    };
  }
  if (['RADI_ALL', 'ALL_EDGE_AIR', 'ALL_EDGE_ELEMENT'].includes(operand)) return { param1: 'MIN', param2: '', param3: '', param4: '', param5: '' };
  return { param1: '', param2: '', param3: '', param4: '', param5: '' };
};

function optionCell(raw:unknown, options:SelectOption[], allowText=false, literal=false):SheetCell {
  const value=String(raw??'');
  const labels=new Map(options.map(option=>[option.value,literal ? option.label : uiText(option.label)]));
  const choices=labels.has(value)?[...labels.keys()]:[value,...labels.keys()];
  const choiceLabel=(id:string)=>labels.get(id)??id;
  return {value,display:choiceLabel(value),choiceLabel,...(allowText?{suggestions:choices}:{choices})};
}

export default function RequirementsSection() {
  const phone=usePhoneLayout();
  const [full,setFull]=useState(false);
  const [groupsOpen,setGroupsOpen]=useState(false);
  const [limitsOpen,setLimitsOpen]=useState(false);
  const [auditOpen,setAuditOpen]=useState(false);
  const [rows, setRows] = useState<RequirementRow[]>([]);
  const [matrixOpen,setMatrixOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selection, setSelection] = useState(new Set<number>());
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const section = useRef<HTMLElement>(null);
  const copiedRowRef = useRef<RequirementRow | null>(null);

  const getEditor = () => (window as any).systemRequirementsEditor;
  const refresh = () => setRows(cloneRows(getEditor()?.getData?.()));

  useEffect(() => {
    const init = (window as any).__cooptInitSystemRequirementsEditor;
    if (typeof init === 'function') init();
    const onChanged = (event: Event) => {
      const detailRows = (event as CustomEvent)?.detail?.rows;
      setRows(cloneRows(Array.isArray(detailRows) ? detailRows : getEditor()?.getData?.()));
    };
    window.addEventListener('coopt:requirements-data-changed', onChanged);
    window.addEventListener('coopt:requirements-updated', onChanged);
    const timer = window.setTimeout(refresh, 0);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('coopt:requirements-data-changed', onChanged);
      window.removeEventListener('coopt:requirements-updated', onChanged);
    };
  }, []);

  const commitRows = (nextRows: RequirementRow[], evaluate = true, structural = false) => {
    const editor = getEditor();
    if (structural) setSelection(new Set());
    const positions = new Map(structural ? nextRows.map((row,i)=>[row,i+1] as const) : []);
    const references = new Map(structural ? rows.map(row=>[String(row.id),positions.get(row)] as const) : []);
    const normalized = nextRows.map((row,index)=>{
      const next:RequirementRow = {...row,id:index+1};
      if (structural && row.operand === 'REQMATH') {
        for (const key of ['param1','param3']) {
          const ref = String(row[key] ?? '');
          if (references.has(ref)) next[key] = String(references.get(ref) ?? '');
        }
      }
      return next;
    });
    editor?.setData?.(normalized);
    editor?.saveToStorage?.();
    setRows(cloneRows(editor?.getData?.() ?? normalized));
    if (evaluate) editor?.scheduleEvaluateAndUpdate?.();
  };

  const patchRow = (id: any, patch: RequirementRow, evaluate = true) => {
    commitRows(rows.map((row) => String(row.id) === String(id) ? { ...row, ...patch } : row), evaluate);
  };

  const addRequirement = () => {
    const editor = getEditor();
    const row = editor?.createDefaultRequirementRow?.() || {
      enabled: true, operand: 'EFFL', configId: '', wavelengthScope: 'ALL', fieldScope: 'ALL',
      param1: '', param2: '', param3: '', param4: '', param5: '', op: '=', tol: 0, target: 0, weight: 1
    };
    const index = selectedId ? Math.max(0, rows.findIndex((entry) => String(entry.id) === selectedId) + 1) : rows.length;
    const next = [...rows];
    next.splice(index, 0, row);
    commitRows(next,true,true);
    setSelectedId(String(index + 1));
    setMatrixOpen(false);
    setExpandedId(String(index + 1));
  };

  const addMemo = () => {
    const index = selectedId ? Math.max(0, rows.findIndex((entry) => String(entry.id) === selectedId) + 1) : rows.length;
    const next = [...rows];
    next.splice(index, 0, { rowType: 'memo', memo: '' });
    commitRows(next,true,true);
    setSelectedId(String(index + 1));
  };

  const deleteSelected = () => {
    if (!selectedId) return;
    commitRows(rows.filter((row) => String(row.id) !== selectedId),true,true);
    setSelectedId(null);
    setExpandedId(null);
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!selectedId) return;
      const target = event.target as HTMLElement | null;
      if (!target || !section.current?.contains(target)) return;
      if (target?.closest('input, select, textarea, [contenteditable="true"]')) return;

      const isModifier = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      if (event.key === 'Delete') {
        event.preventDefault();
        event.stopPropagation();
        deleteSelected();
        return;
      }
      if (!target.closest('.sheet-row-grip')) return;
      if (isModifier && key === 'c') {
        const selectedRow = rows.find((row) => String(row.id) === selectedId);
        if (!selectedRow) return;
        copiedRowRef.current = cloneRows([selectedRow])[0] ?? null;
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (isModifier && key === 'v' && copiedRowRef.current) {
        const selectedIndex = rows.findIndex((row) => String(row.id) === selectedId);
        const insertIndex = selectedIndex >= 0 ? selectedIndex + 1 : rows.length;
        const nextRows = [...rows];
        nextRows.splice(insertIndex, 0, cloneRows([copiedRowRef.current])[0]);
        event.preventDefault();
        event.stopPropagation();
        commitRows(nextRows,true,true);
        setSelectedId(String(insertIndex + 1));
        setExpandedId(null);
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [rows, selectedId]);

  const moveRow = (from:number,to:number) => {
    const next = [...rows];
    const [row] = next.splice(from,1);
    next.splice(to,0,row);
    commitRows(next,true,true);
    setSelectedId(String(to+1));
    setExpandedId(expandedId===null ? null : String(next.findIndex(item=>String(item.id)===expandedId)+1));
  };

  const configurationOptions = (): SelectOption[] => {
    const values = getEditor()?.getConfigurationList?.() || {};
    return Object.entries(values).map(([value, label]) => ({ value, label: String(label) }));
  };
  const wavelengthOptions = (id: any): SelectOption[] => cloneRows(getEditor()?._getWavelengthOptions?.(id)) as SelectOption[];
  const fieldOptions = (configId: any): SelectOption[] => cloneRows(getEditor()?._getObjectOptions?.(configId)) as SelectOption[];
  const scopeOptions = (kind: 'wavelength' | 'field', row: RequirementRow): SelectOption[] => [
    ...(kind === 'wavelength' && getScopeParamKey(row.operand, 'wavelength')
      ? [{ value: 'PRIMARY', label: 'Primary wavelength' }]
      : [{ value: 'DEFAULT', label: 'Operand default' }]),
    ...(kind === 'wavelength' && allWaves(row.operand)==='EACH'
      ? [{ value:'ALL', label:'Weighted spectrum' }, { value:'EACH', label:'All wavelengths' }]
      : [{ value: 'ALL', label: kind === 'wavelength' ? 'All wavelengths' : 'All fields' }]),
    ...(kind === 'wavelength' ? wavelengthOptions(row.configId) : fieldOptions(row.configId))
      .filter((option) => option.value).map(option=>({...option,label:analysisChoice(option.label)}))
  ];

  const updateAllEnabled = (enabled: boolean) => commitRows(rows.map((row) => row.rowType === 'memo' ? row : { ...row, enabled }));
  const updateAllWeights = () => commitRows(rows.map((row) => row.rowType === 'memo' ? row : { ...row, weight: 1 }));

  const selectedIndex = rows.findIndex(row=>String(row.id)===selectedId);
  const selected = rows[selectedIndex];
  const selectedRows = selection.has(selectedIndex) && [...selection].every(i=>!!rows[i])
    ? selection : new Set(selectedIndex<0?[]:[selectedIndex]);
  const operands = [...selectedRows].filter(i => rows[i].rowType !== 'memo');
  const canEvaluateBoth = selected && operands.length === 1 && getScopeParamKey(selected.operand,'field')
    && getScopeParamKey(selected.operand,'wavelength');
  const fields = fieldOptions(selected?.configId).filter(o=>o.value);
  const waves = wavelengthOptions(selected?.configId).filter(o=>o.value);
  const {preview, visibleRows, measurement} = useVisibleRequirements(rows);
  const result: ConditionResult | undefined = selected &&
    (measurement(selected)?.result ?? getEditor()?.getConditionResult?.(selected.id));
  const merge = operands.length > 1 && selectedRows.size === operands.length && canCombine(rows, operands, fields.length, waves.length);
  const all = canEvaluateBoth && selected.fieldScope === 'ALL' && selected.wavelengthScope === allWaves(selected.operand);
  const showConditions = (id: string) => {
    setSelectedId(id);
    setExpandedId(null);
    setMatrixOpen(true);
  };
  const useAll = () => {
    if (!merge && !canEvaluateBoth) return;
    const start = Math.min(...operands);
    const first = rows[start];
    const combined: RequirementRow = { ...first, fieldScope:'ALL', wavelengthScope:allWaves(first.operand),
      current:null, status:'Pending', _violation:null, _contribution:null };
    for (const scope of ['field','wavelength'] as const) {
      const key = getScopeParamKey(first.operand,scope);
      if (key) combined[key]='';
    }
    if (merge) {
      combined.rationale = [...new Set(rows.filter((_,i)=>selectedRows.has(i)).map(r=>r.rationale).filter(Boolean))].join('\n');
      commitRows(rows.flatMap((r,i)=> i===start ? [combined] : operands.includes(i) ? [] : [r]),true,true);
    } else {
      patchRow(first.id,combined);
    }
    showConditions(String(start+1));
  };
  const recalculate = async () => {
    await getEditor()?.evaluateAndUpdateNow?.({reason:'update-button'});
    refresh();
  };
  const dimensions = result ? new Set(result.cells.map(c=>c.field)).size + ' × ' + new Set(result.cells.map(c=>c.wave)).size
    : all ? fields.length + ' × ' + waves.length : '';
  const selectionHint = uiText('Select a range with Shift or drag. Use Ctrl or Command to select separate rows.');
  const detailed = rows.find(row=>String(row.id)===expandedId && row.rowType!=='memo');
  const keys = ['enabled','operand','op','target','tol','weight','current','status','_contribution','configId','wavelengthScope','fieldScope'];
  const headings = ['On','Requirement','Comparison','Target','Tolerance','Weight','Current','Status','Score','Config','Wavelength','Field'];
  const operandGroups = operandLists[getUiLanguage()==='ja' ? 'ja' : 'en'];
  const cells:SheetCell[][] = visibleRows.map(row=>{
    if (row.rowType==='memo') return keys.map(key=>key==='operand'
      ? {value:String(row.memo??'')} : {value:'',readOnly:true});
    const numeric = (key:string):SheetCell=>({value:String(row[key]??''),numeric:true,normalize:value=>{
      if(value.trim() && !Number.isFinite(Number(value))) throw Error(uiText('Enter a number.'));
      return value.trim();
    }});
    const minimizing = displayRms(row) && ['NG','OK'].includes(row.status) && typeof row.current==='number';
    return [
      {value:row.enabled===false?'0':'1',toggle:'checkbox',choices:['0','1']},
      {value:String(row.operand??''),display:operandLabel(row.operand),choices:REQUIREMENT_OPERAND_KEYS,choiceGroups:operandGroups,choiceLabel:operandLabel},
      {value:row.op||'=',choices:['=','<=','>=']},numeric('target'),numeric('tol'),numeric('weight'),
      {value:String(row.current??''),display:formatValue(row.current,row.operand),readOnly:true,
        hint:row.current==='FAIL' ? obstruction((measurement(row)?.result ?? getEditor()?.getConditionResult?.(row.id))?.worst) : undefined},
      {value:String(row.status??''),display:minimizing ? uiText('Minimize') : statusLabel(row.status),readOnly:true},
      {value:String(row._contribution??''),display:formatValue(row._contribution),readOnly:true},
      optionCell(row.configId,configurationOptions(),false,true),
      ...(['wavelength','field'] as const).map(kind=>isConnectedOperand(row.operand)||!getScopeParamKey(row.operand,kind)?{value:'',display:'—',readOnly:true}:
        optionCell(row[kind==='field'?'fieldScope':'wavelengthScope']??'DEFAULT',scopeOptions(kind,row))),

    ];
  });
  const applyEdits = (edits:SheetEdit[]) => {
    const next = rows.map(row=>({...row}));
    for (const {r,c,value} of edits) {
      const row=next[r], key=keys[c];
      if (row.rowType==='memo') row.memo=value;
      else if(key==='operand') {
        if (row.operand === value) continue;
        Object.assign(row, {operand:value, param5:'', current:null, status:'', _violation:null, _contribution:null},
          getOperandDefaults(value,row));
        // The editor stores wavelength only in wavelengthScope. Mirror the
        // explicit field in the new operand's field parameter when supported.
        if (row.wavelengthScope === 'EACH') row.wavelengthScope = allWaves(value);
        const fieldKey=getScopeParamKey(value,'field');
        if (fieldKey && /^[1-9]\d*$/.test(row.fieldScope)) row[fieldKey]=row.fieldScope;
      }
      else row[key]=key==='enabled' ? value==='1' : value;
    }
    commitRows(next);
  };
  const compact=phone && !full;
  return <>
    {groupsOpen && <DiscreteGroups back={()=>setGroupsOpen(false)}/>}
    {auditOpen && <DigitAudit phone={compact} back={()=>setAuditOpen(false)}/>}
    {limitsOpen && <LensConstraints phone={compact} back={()=>setLimitsOpen(false)}/>}
    {compact && !limitsOpen && !auditOpen && !groupsOpen && <PhoneRequirements groups={()=>setGroupsOpen(true)} digits={()=>setAuditOpen(true)} rows={rows} cells={cells} headings={headings} limits={()=>setLimitsOpen(true)}
      selected={selectedIndex} select={id=>{setSelectedId(id);setExpandedId(id);setMatrixOpen(false);setSelection(new Set());}}
      add={addRequirement} change={applyEdits} remove={deleteSelected} save={commitRows}
      recalculate={recalculate} full={()=>setFull(true)}
      details={selected && selected.rowType!=='memo' && <RequirementDetails compact
        row={selected} rows={rows} patch={(patch,evaluate)=>patchRow(selected.id,patch,evaluate)}
        configurationOptions={configurationOptions()} wavelengthOptions={scopeOptions('wavelength',selected)} fieldOptions={scopeOptions('field',selected)}/>}/>}
    <section ref={section} className="merit-function-section requirements-section ide-section-card" id="requirements-container" aria-label={uiText("Requirements")}
      style={compact||limitsOpen||auditOpen||groupsOpen?{display:'none'}:undefined}>
      {phone && <div className="phone-target-tools"><button type="button" onClick={()=>setFull(false)}>{uiText('Compact columns')}</button></div>}
      <div className="merit-function-buttons-container ide-toolbar window-commandbar" role="toolbar" aria-label={uiText("Requirements controls")}>
        <button className="window-primary-action" type="button" onClick={addRequirement}>{uiText("Add requirement")}</button>
        <button type="button" onClick={()=>setLimitsOpen(true)}>{uiText("Variable limits")}</button>
        <button type="button" onClick={()=>setGroupsOpen(true)}>{uiText("Discrete variable groups")}</button>
        <button type="button" className="requirements-react-detailsButton" disabled={!rows.some(row=>row.rowType!=='memo') || selected?.rowType==='memo'}
          aria-expanded={!!detailed} onClick={()=>{
            setMatrixOpen(false);
            const row=selected??rows.find(item=>item.rowType!=='memo');
            if(row){setSelectedId(String(row.id));setExpandedId(detailed?.id===row.id?null:String(row.id));}
          }}>{uiText('Details')}</button>
        {operands.length > 1
          ? <button type="button" onClick={useAll} disabled={!merge} title={uiText('Combine only matching rows covering every field and wavelength once.')}>{uiText('Combine into one')}</button>
          : <>
            {canEvaluateBoth && !all && <button type="button" onClick={useAll}>{uiText('All fields × all wavelengths')}</button>}
            {selected?.operand==='ALL_EDGE_ELEMENT' && <button type="button" aria-expanded={matrixOpen}
              onClick={()=>matrixOpen?setMatrixOpen(false):showConditions(String(selected.id))}>{uiText('Condition breakdown')}</button>}
            {selected && (getScopeParamKey(selected.operand,'field') || getScopeParamKey(selected.operand,'wavelength')) &&
              <button type="button" aria-expanded={matrixOpen} onClick={()=>{
                if (matrixOpen) setMatrixOpen(false);
                else { showConditions(String(selected.id)); if (!result) void recalculate(); }
              }}>{uiText('Condition breakdown')}{dimensions && ' ' + dimensions}</button>}
          </>}
        <select className="requirements-bulk-operand" value="" disabled={operands.length<2}
          title={selectionHint} aria-label={uiText('Change selected requirements')}
          onChange={event=>{
            const value=event.currentTarget.value;
            if (value && operands.length>1) applyEdits(operands.map(r=>({r,c:keys.indexOf('operand'),value})));
          }}>
          <option value="" disabled>{uiText('Bulk change')}{operands.length>1 ? ' ('+operands.length+')' : ''}</option>
          <SheetOptions choices={REQUIREMENT_OPERAND_KEYS} groups={operandGroups} label={operandLabel}/>
        </select>
        <details className="window-action-menu">
          <summary aria-label={uiText("More requirement actions")}>{uiText("More")}</summary>
          <div className="window-action-menu__panel window-action-menu__panel--wide" role="group" aria-label={uiText("Requirement actions")} onClick={(event) => { const menu = event.currentTarget.closest('details'); if (menu) menu.open = false; }}>
            <button type="button" onClick={()=>setAuditOpen(true)}>{uiText("Digit check")}</button>
            <button type="button" onClick={addMemo}>{uiText("Add memo")}</button>
            <button id="update-requirement-btn" type="button" onClick={async () => { await getEditor()?.updateAllConfigsAndEvaluate?.(); refresh(); }}>{uiText("Recalculate all")}</button>
            <div className="window-action-menu__divider" />
            <button type="button" onClick={() => updateAllEnabled(true)}>{uiText("Enable all")}</button>
            <button type="button" onClick={() => updateAllEnabled(false)}>{uiText("Disable all")}</button>
            <button type="button" onClick={updateAllWeights}>{uiText("Reset weights to 1")}</button>
            <button type="button" disabled={!!preview} title={uiText("Set unmet weights to 1 and met weights to 0.1. Keep disabled, unmeasured and minimized rows.")}
              onClick={async () => { await getEditor()?.prioritizeUnmetWeights?.(); refresh(); }}>{uiText("Prioritize unmet rows")}</button>
            <div className="window-action-menu__divider" />
            <button className="is-danger" type="button" onClick={deleteSelected} disabled={!selectedId}>{uiText("Delete selected")}</button>
          </div>
        </details>
      </div>

      {!compact && <SurfaceSession view="targets"/>}
      <div className="requirements-layout">
        <div id="table-system-requirements" className="ide-table-container requirements-react-table record-sheet" data-react-managed="true">
          <LensSheet caption={uiText('Requirements')} headings={headings} rowHeading="Num" cells={cells}
            rowSelection={{indices:selectedRows, change:setSelection, hint:selectionHint}}
            rowLabels={rows.map(row=>String(row.id))} selectedRow={selectedIndex} onSelectRow={i=>{
              const row=rows[i];setSelectedId(String(row.id));
              if(expandedId!==null) setExpandedId(row.rowType==='memo'?null:String(row.id));
            }} apply={applyEdits} onMoveRow={moveRow}/>
          {!rows.length && <p className="requirements-react-empty">{uiText('No requirements defined. Click Add Requirement to create one.')}</p>}
        </div>
        {matrixOpen && selected?.operand==='ALL_EDGE_ELEMENT' && operands.length===1 &&
          <EdgeDetails row={visibleRows[selectedIndex]} full/>}
        {matrixOpen && selected && operands.length===1 &&
          (getScopeParamKey(selected.operand,'field') || getScopeParamKey(selected.operand,'wavelength')) &&
          <EvaluationMatrix row={visibleRows[selectedIndex]} result={result} fields={fields} waves={waves} recalculate={recalculate}/>}
        {detailed && <RequirementDetails key={String(detailed.id)+detailed.operand} row={detailed} rows={rows} patch={(patch,evaluate)=>patchRow(detailed.id,patch,evaluate)}
          configurationOptions={configurationOptions()} wavelengthOptions={scopeOptions('wavelength',detailed)} fieldOptions={scopeOptions('field',detailed)}/>}
        <div id="requirement-inspector" className="operand-inspector requirement-inspector" style={{ display: 'none' }}><div id="requirement-inspector-content" /></div>
      </div>
    </section>
  </>;
}

function SphereReading({opd}: {opd:NonNullable<ConditionValue['opd']>}) {
  const t=useLabel();
  const {exitPupil:ref,radiusMm,referenceMode}=opd;
  return <small style={{display:'block',fontWeight:'normal'}} data-reference={referenceMode}
    data-radius={radiusMm} data-exit-pupil-z={ref.positionFromLastSurfaceMm}>
    {opdSourceName(ref.source,t)} · S{ref.lastSurface} {t('頂点基準','vertex')}<br/>
    z = {ref.positionFromLastSurfaceMm.toFixed(9)} mm<br/>R = {radiusMm.toFixed(9)} mm
  </small>;
}

function EvaluationMatrix({ row, result, fields, waves, recalculate }: {
  row: RequirementRow; result?: ConditionResult; fields: SelectOption[]; waves: SelectOption[]; recalculate: () => void;
}) {
  if (!result) return <div className="requirement-matrix-summary">
    {uiText('Recalculation pending')} <button type="button" onClick={recalculate}>{uiText('Recalculate all')}</button>
  </div>;
  const { cells, worst, rms } = result;
  const fieldIds = [...new Set(cells.map(cell => cell.field))];
  const waveIds = [...new Set(cells.map(cell => cell.wave))];
  const byIndex = new Map(cells.map(c => [c.field + '/' + c.wave, c]));
  const waveTitle = (id: string) => {
    if (id === 'PRIMARY') return uiText('Primary wavelength');
    if (id === 'ALL_WEIGHTED') return uiText('Weighted spectrum');
    const text = waves.find(opt => opt.value === id)?.label;
    const nm = Number(text?.split(':')[1]?.split('µm')[0]) * 1000;
    return Number.isFinite(nm) ? id + ' · ' + Number(nm.toFixed(4)) + ' nm' : id || uiText('Current');
  };
  return <div className="requirement-matrix">
    <div className="requirement-matrix-summary">
      <strong>{row.id} · {operandLabel(row.operand)}</strong>
      {rms && <span>RMS {formatValue(row.current, row.operand)}</span>}
      <span>{uiText(rms ? 'Peak value' : 'Worst condition')} {formatValue(worst.current, row.operand)}</span>
      {obstruction(worst) && <span role="status">{obstruction(worst)}</span>}
    </div>
    <div className="requirement-matrix-scroll">
      <table aria-label={uiText('Condition breakdown')}>
        <thead><tr><th scope="col">{uiText('Field')}</th>
          {waveIds.map(id => <th scope="col" key={id}>{waveTitle(id)}</th>)}
        </tr></thead>
        <tbody>{fieldIds.map(f => <tr key={f}>
          <th scope="row">{fields.find(opt => f && opt.value === f)?.label ?? (f || '—')}</th>
          {waveIds.map(w => {
            const c = byIndex.get(f + '/' + w);
            if (!c) return <td key={w}>—</td>;
            const failed = c.violation == null || (!rms && c.violation > 0);
            return <td key={w} className={failed ? 'is-failed' : c.field === worst.field && c.wave === worst.wave ? 'is-peak' : ''}
              title={failed ? obstruction(c) ?? statusLabel('NG') : c === worst ? uiText('Worst condition') : ''}>
              {failed && <span aria-hidden="true">! </span>}{formatValue(c.current, row.operand)}
              {c.opd && <SphereReading opd={c.opd}/>}
            </td>;
          })}
        </tr>)}</tbody>
      </table>
    </div>
  </div>;
}

function RequirementDetails({ row, rows, patch, configurationOptions, wavelengthOptions, fieldOptions, compact }: {
  compact?:boolean;
  row: RequirementRow; rows: RequirementRow[]; patch: (patch: RequirementRow, evaluate?: boolean) => void;
  configurationOptions: SelectOption[]; wavelengthOptions: SelectOption[]; fieldOptions: SelectOption[];
}) {
  const parameters = Array.isArray(OPERAND_DEFINITIONS[String(row.operand)]?.parameters) ? OPERAND_DEFINITIONS[String(row.operand)].parameters : [];
  const wavelengthParamKey = getScopeParamKey(row.operand, 'wavelength');
  const fieldParamKey = getScopeParamKey(row.operand, 'field');
  const [selectedParam,setSelectedParam]=useState(0);
  const field = (label:string,key:string,options?:SelectOption[],allowText=false)=>({
    label:uiText(label),key,cell:options?optionCell(row[key],options,allowText,key==='configId'):{value:String(row[key]??'')}
  });
  const parameterOptions = (parameter: any): SelectOption[] | null => {
    const operand = String(row.operand ?? '').trim();
    const key = String(parameter?.key ?? '').trim();
    const label = String(parameter?.label ?? '').trim();
    const description = String(parameter?.description ?? '');
    if (operand==='REAY' && key==='param1') return getOpticalRows(row.configId).slice(1).map((s,i)=>({
      value:String(i+1),label:'S'+(i+1)+(s?.comment?' · '+s.comment:'')
    }));
    const connected=connectedRequirementOptions(row,key);
    if(connected) return connected;
    if (isInterfaceMetric(operand)&&key==='param3') return getOpticalRows(row.configId).slice(1,-1).map((s,i)=>({
      value:String(i+1),label:'S'+(i+1)+(s?.comment?' · '+s.comment:'')
    }));
    if (isZoneMetric(operand)) {
      if(key==='param2')return [{value:'surface',label:uiText('Surface only')},{value:'lens',label:uiText('Single lens')},
        {value:'system',label:uiText('Entire system')}];
      if(key==='param3')return powerFaces(row);
    }
    if ((label === 'Field idx' || label === 'Object idx') && fieldOptions.length > 0) return fieldOptions;
    if (label === 'Axis') return [{ value: '', label: '(Default)' }, { value: 'X', label: 'X' }, { value: 'Y', label: 'Y' }];
    if (label === 'MTF Type') return ['MTFT', 'MTFS', 'MTFA'].map((value) => ({ value, label: operandLabel(value) }));
    if (label === 'Metric') return [{ value: '', label: '(default rms)' }, { value: 'rms', label: 'RMS' }, { value: 'dia', label: 'Diameter' }];
    if (label === 'Component') return [{ value: '', label: '(default total)' }, { value: 'total', label: 'Total' }, { value: 'meridional', label: 'Meridional' }, { value: 'sagittal', label: 'Sagittal' }];
    if (label === 'Raynum') return ['11', '21', '51', '101', '501'].map((value) => ({ value, label: value }));
    if (label === 'Unit') return [{ value: '', label: '(default waves)' }, { value: 'waves', label: 'waves' }, { value: 'um', label: 'µm' }];
    if (label === 'Sampling') return ['16', '32', '64', '128', '256', '512', '1024', '2048', '4096'].map((value) => ({ value, label: `${value}×${value}` }));
    if (operand === 'ZERN_COEFF' && key === 'param5') return zernikeOptions(String(row[key]??''),uiText);
    if (label === 'Mode' && ['GAP', 'THIC', 'ALL_EDGE_AIR', 'ALL_EDGE_ELEMENT', 'RADI_ALL'].includes(operand)) return [{ value: 'MIN', label: 'Min' }, { value: 'MAX', label: 'Max' }];
    if (label === 'Mode') {
      if (operand === 'PP1' || operand === 'PP2') return [{ value: '', label: 'Surface Range' }, { value: 'ZG', label: 'Zoom Group' }];
      return [{ value: '0', label: 'Imaging' }, { value: '1', label: 'Afocal' }];
    }
    if (label === 'Scope') {
      const options = getSurfaceOptions(row, true);
      getSubsystems(row.configId).forEach((block, index) => {
        const blockId = String(block?.id ?? '').trim();
        if (blockId) options.push({ value: blockId, label: `${getSystemLabel(block, index)}` });
        const zoomGroup = String(block?.parameters?.zoomGroup ?? '').trim();
        if (zoomGroup && !options.some((option) => option.value === `ZG:${zoomGroup}`)) options.push({ value: `ZG:${zoomGroup}`, label: `${zoomGroup} (${uiText('Zoom Group')})` });
      });
      return options;
    }
    if (((label === 'S1' || label === 'S2' || description.includes('Surface')) && !(operand === 'PP1' || operand === 'PP2')) || ((operand === 'PP1' || operand === 'PP2') && row.param4 !== 'ZG' && (key === 'param2' || key === 'param3'))) return getSurfaceOptions(row, label === 'S1');
    if ((operand === 'PP1' || operand === 'PP2') && row.param4 === 'ZG' && key === 'param2') return [{ value: '', label: '(select zoom group)' }, ...Array.from(new Set(getSubsystems(row.configId).map((block) => String(block?.parameters?.zoomGroup ?? '').trim()).filter(Boolean))).map((value) => ({ value, label: value }))];
    if (operand === 'REQMATH' && (key === 'param1' || key === 'param3')) return [{ value: '', label: '(select requirement)' }, ...rows.filter((entry) => entry.rowType !== 'memo').map((entry) => ({ value: String(entry.id), label: `${entry.id}: ${operandLabel(String(entry.operand || 'Requirement'))}${String(entry.id) === String(row.id) ? uiText(' (self)') : ''}` }))];
    if (operand === 'REQMATH' && key === 'param2') return ['+', '-', '*', '/'].map((value) => ({ value, label: value }));
    if (key === 'param1' && operand === 'EDGE') return getElementAndGapOptions(row, 'elements');
    if (key === 'param1' && operand === 'EDGE_AIR') return getElementAndGapOptions(row, 'gaps');
    if (key === 'param1' && operand === 'CTCT') return getElementAndGapOptions(row, 'both');
    if ((key === 'param1' && operand === 'RADI') || ((key === 'param1' || key === 'param2') && operand === 'SDIST')) {
      const options = getSurfaceOptions(row, false, operand === 'SDIST');
      return operand === 'SDIST' ? [{ value: '', label: '(select surface)' }, ...options] : options;
    }
    if (key === 'param2' && operand==='ALL_EDGE_ELEMENT')
      return [{value:'',label:'Each clear radius'},...(getHeightOptions(row)??[])];
    if (key === 'param2' && ['EDGE', 'EDGE_AIR'].includes(operand)) return getHeightOptions(row);
    if (key === 'param3' && ['EDGE', 'ALL_EDGE_ELEMENT', 'EDGE_AIR'].includes(operand)) return [{ value: '', label: '(Radial)' }, { value: 'X', label: 'X' }, { value: 'Y', label: 'Y' }];
    if (key === 'param5' && operand.startsWith('SPOT_SIZE')) return [{ value: '', label: '(Image)' }, ...getSurfaceOptions(row)];
    return null;
  };
  const parameterControl = (parameter: any, index: number) => {
    const key = String(parameter?.key || `param${index + 1}`);
    const label = isConnectedOperand(row.operand) && parameter?.label==='Component' ? 'Connected system'
      : parameter?.label==='Component' ? 'Aberration component' : String(parameter?.label || `P${index + 1}`).replace(/Object/g, 'Field');
    if (isAnnulus(row.operand) && String(row.param4).startsWith('zone:') && ['param4','param5'].includes(key)) return null;
    if ((row.operand === 'PP1' || row.operand === 'PP2') && row.param4 === 'ZG' && key === 'param3') return null;
    if (row.operand === 'EFL' && key === 'param2') {
      const blocks = getSubsystems(row.configId);
      const options: SelectOption[] = [{ value: 'ALL', label: 'All blocks' }];
      blocks.forEach((block, blockIndex) => {
        const blockId = String(block?.id ?? '').trim();
        if (blockId) options.push({ value: blockId, label: getSystemLabel(block, blockIndex) });
        const zoomGroup = String(block?.parameters?.zoomGroup ?? '').trim();
        if (zoomGroup && !options.some((option) => option.value === zoomGroup)) options.push({ value: zoomGroup, label: `${zoomGroup} (${uiText('Zoom Group')})` });
      });
      return field(label,key,options,true);
    }
    const options = parameterOptions(parameter);
    return field(label,key,options??undefined);
  };
  const fields = [
    field('Config','configId',configurationOptions),
    ...(row.op === '=' || row.op === '<=' || row.op === '>=' ? [{ label: uiText('SQP / AL role'), key: 'sqpRole',
      cell: optionCell(requirementRole(row), [
        { value: 'constraint', label: 'Hard limit' }, { value: 'objective', label: 'Optimization objective' },
      ]) }] : []),
    ...(!isConnectedOperand(row.operand) && wavelengthParamKey ? [field('Wavelength','wavelengthScope',wavelengthOptions)] : []),
    ...(!isConnectedOperand(row.operand) && fieldParamKey ? [field('Field','fieldScope',fieldOptions)] : []),
    ...parameters.filter((parameter:any)=>![wavelengthParamKey,fieldParamKey].includes(String(parameter?.key??'')))
      .map(parameterControl).filter((item:ReturnType<typeof parameterControl>)=>item!==null)
  ];
  const powerRow=isAnnulus(row.operand)?getOpticalRows(row.configId)[Number(row.param3)]:null;
  const zones=powerRow?.shape?.base?.zones;
  const tracking=isAnnulus(row.operand)&&String(row.param4).startsWith('zone:');
  const paired=Array.isArray(zones)&&zones.some((z:any)=>'zone:'+z.id===row.param4);
  const zonePick=(tracking||Array.isArray(zones))&&<label className="requirement-rationale">{uiText('Use zone radii')}
    <select value={tracking?String(row.param4):''} onChange={e=>{
      const value=e.target.value;
      if(value.startsWith('zone:'))return patch({param4:value,param5:''});
      if(!value)return patch({param4:'0',param5:''});
      const i=Number(value);
      patch({param4:String(zones[i].innerMm),param5:String(zones[i+1]?.innerMm??powerRow.semidia)});
    }}>
      <option value="">{uiText('Manual interval')}</option>
      {tracking && !paired && <option disabled value={String(row.param4)}>{uiText('Missing zone')}</option>}
      {Array.isArray(zones)&&[true,false].map(follow=><optgroup key={String(follow)}
        label={uiText(follow?'Track both boundaries':'Copy current radii')}>
        {zones.map((z:any,i:number)=><option key={z.id} value={follow?'zone:'+z.id:String(i)}>
          {follow?uiText('Follow zone')+' ':''}{i+1} · {z.innerMm} – {zones[i+1]?.innerMm??powerRow.semidia} mm
        </option>)}
      </optgroup>)}
    </select>
  </label>;
  const profileNote=row.operand==='ZONE_POWER' && <span className="zone-power-limit">{
    getUiLanguage()==='ja'
      ? '各区間の65点を判定。現在値は'+(row.op==='<='?'最大値':row.op==='>='?'最小値':'目標から最も離れた屈折力')+'です。'
      : '65 heights per interval. Current shows the '+(row.op==='<='?'maximum':row.op==='>='?'minimum':'power farthest from the target')+'.'
  }</span>;
  const estimate=usesVertexPower(row.operand) && <ParaxialEstimate rows={getOpticalRows(row.configId)} />;
  const rationale=<label className="requirement-rationale">{uiText('Rationale')}<textarea value={String(row.rationale??'')}
      onChange={event=>patch({rationale:event.target.value},false)}/></label>;
  if (compact) return <>
    {fields.map(({label,cell,key})=><PhoneField key={key} cell={cell} label={label} change={value=>patch({[key]:value})}/>)}
    {estimate}
    {zonePick}
    {profileNote}
    {row.operand==='ALL_EDGE_ELEMENT' && <EdgeDetails row={row}/>}
    {isPhaseOperand(row.operand)&&<PhaseDetails row={{...row,operand:row.operand}}/>}
    {rationale}
  </>;
  return <div className="requirement-detail-sheet record-sheet">
    <LensSheet caption={uiText('Details')+' · '+row.id+' · '+operandLabel(row.operand)} rowHeading="Parameter"
      headings={['Value']} rowLabels={fields.map(item=>item.label)} cells={fields.map(item=>[item.cell])}
      selectedRow={Math.min(selectedParam,fields.length-1)} onSelectRow={setSelectedParam}
      apply={edits=>patch(Object.fromEntries(edits.map(edit=>[fields[edit.r].key,edit.value])))}/>
    {estimate}
    {isAnnulus(row.operand)?<div className="zone-requirement-side">{zonePick}{profileNote}{rationale}</div>
      :isPhaseOperand(row.operand)?<div className="phase-detail-side">
      <PhaseDetails row={{...row,operand:row.operand}}/><details><summary>{uiText('Rationale')}</summary>{rationale}</details></div>:rationale}
  </div>;
}
