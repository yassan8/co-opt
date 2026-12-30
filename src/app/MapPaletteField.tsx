import {getUiLanguage} from '../shared/ui-language';
import {mapGradient,mapOptions,mapRamp,setMapPalette,type MapPalette} from '../shared/map-palette';
import {useMapPalette} from '../shared/use-map-palette';

export function MapPaletteField({compact=false}:{compact?:boolean}={}){
  const value=useMapPalette();
  const ja=getUiLanguage()==='ja';
  return <div className="optical-palette">
    <label><span>{ja?'2Dカラーマップ':'2D colour map'}</span>
      <select data-palette="map2d" value={value} onChange={e=>setMapPalette(e.target.value as MapPalette)}>
        {Object.entries(mapOptions).map(([key,names])=><option key={key} value={key}>{names[ja?0:1]}</option>)}
      </select>
    </label>
    <div className="optical-palette-preview" aria-hidden="true">
      <i style={{background:mapGradient(mapRamp(value,'intensity'))}}/>
      {value==='auto'&&<i style={{background:mapGradient(mapRamp(value,'signed'))}}/>}
    </div>
    {!compact&&<small>{ja?'自動では強度と正負で配色を分けます。PSFは「疑似カラー」で反映します。':'Automatic separates intensity and signed maps. For PSF select Pseudo color.'}</small>}
  </div>;
}
