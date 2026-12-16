import {EquationPanel, Formula, useEquationView} from './EquationPanel';
import {projectSurfaceShape} from '../../analysis/surface-model.mjs';
import {useLabel,type Data} from './SurfaceControls';
import {sagEquations,surveyEquations} from './surface-equations';

export function SurveyEquation({check}:{check:Data}) {
  return <Formula lines={surveyEquations(check)}/>;
}

export function SurfaceEquation({shape,row,index}:{shape?:Data;row?:Data;index?:number}) {
  const t=useLabel();
  const view=useEquationView();
  const {expanded,values,source}=view;
  let lines:string[]=[],net=false,constant=false,description='',large=false;
  try {
    const face=shape??projectSurfaceShape(row,index);
    const parts:Data[]=face.deformations??[];
    net=face.kind==='nurbsPatch'||parts.some(d=>d.kind==='nurbsHeight');
    constant=face.kind==='nurbsPatch'||(face.base?.kind==='plane'&&!parts.length);
    // Limit typesetting work on dense prescriptions. The full numeric
    // expansion can still be copied from the plain-text TeX view.
    large=(face.base?.terms?.length??0)+parts.reduce((n,d)=>n+(d.terms?.length??0),0)>512;
    const sphere=!shape && /^(spherical|standard)$/i.test(row?.surfType??'Spherical') &&
      face.base?.kind==='conic' && face.base.k===0 && !parts.length;
    if(expanded)lines=sagEquations(face,values&&!constant&&(!large||source),sphere);
    if(sphere)description=t('曲率 c は 1/R です。半径 R はレンズデータエディタで編集します。',
      'Curvature c is 1/R. Edit radius R in the lens data editor.');
    else if(net)description=t('N はBスプライン基底、w は重み。制御点と重みは下表を参照。',
      'N denotes the B-spline basis and w the weight. See the control net below.');
    else if(parts.some(d=>['qbfs','q2d'].includes(d.kind)))description=t('Q はForbes多項式。L は正規化半径です。','Q denotes a Forbes polynomial. L is the normalization radius.');
    else if(parts.some(d=>['qcon','zernikeRMS'].includes(d.kind)))description=t('P はヤコビ多項式。L は正規化半径です。','P denotes a Jacobi polynomial. L is the normalization radius.');
    else if(parts.some(d=>d.kind==='xy'))description=t(
      'A は係数（mm）、i は x の次数、j は y の次数です。', 'A is the coefficient (mm). i and j are the powers of x and y.');
    else if(parts.some(d=>d.kind==='chebyshev'))description=t('T は第1種チェビシェフ多項式です。','T denotes a Chebyshev polynomial of the first kind.');
    else if(!values&&face.base?.kind==='conic')description=t('c は曲率（1/R）、k は円錐定数です。','c is curvature (1/R) and k is the conic constant.');
  } catch {
    // Intermediate edits may have blanks or invalid orders. Never show a previous curve.
    if(!shape)return null;
  }
  return <EquationPanel view={view} title={t('面の式','Surface equation')}
    units={t('局所座標 · mm','Local coordinates · mm')} canSubstitute={!constant&&(!large||source)}>
    {lines.length?<><Formula lines={lines} source={source}/>
      {lines.some(line=>line.includes('\\in I'))&&<div className="sv-eq-note">{t(
        'I は表にある次数の集合です。','I denotes the set of indices in the table.')}{large&&t(
        ' 展開した数値式はTeXで確認できます。',' Use TeX to expand the numerical expression.')}</div>}
      {description&&<div className="sv-eq-note">{description}</div>}</>:
      <span>{t('入力値と項数を確認してください。','Check the parameters and number of terms.')}</span>}
  </EquationPanel>;
}
