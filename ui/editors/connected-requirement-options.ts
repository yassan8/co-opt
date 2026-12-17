import { isConnectedOperand, isPhaseOperand } from '../../data/connected-operand-definitions';
import { connectedSubsystems,opticalSubsystems } from '../../data/optical-subsystems';
import { loadSystemConfigurations } from '../../data/table-configuration';
import { uiText } from '../../src/shared/ui-language';

export function connectedRequirementOptions(row:Record<string,any>,field:string){
  if(!isConnectedOperand(row.operand) || field!=='param1' &&
    !(field==='param2' && ['FRINGE_RMS_DN','PROFILE_RMS_UM'].includes(row.operand))) return null;
  const project=loadSystemConfigurations();
  const config=project.configurations.find(c=>String(c.id)===String(row.configId || project.activeConfigId));
  const phase=isPhaseOperand(row.operand);
  const options=[{value:'',label:phase?uiText('First split path'):field==='param1'?'接続系を自動選択':'谷幅を選択'}];
  if(config && field==='param1'){
    const ids=new Set(connectedSubsystems(config).flatMap(e=>[e.from,e.to]));
    if(phase){
      // Do not offer the common entrance and detector as a measurement arm.
      const edges=connectedSubsystems(config);
      for(const id of ids)if(!edges.some(e=>e.from===id)||!edges.some(e=>e.to===id))ids.delete(id);
    }
    for(const g of opticalSubsystems(config).filter(g=>ids.has(g.id))) options.push({value:g.id,label:uiText(g.name)});
  }else if(config){
    for(const gap of config.meridionalScanSettings?.gapsUm??[10,20,30,40]) options.push({value:String(gap),label:gap+' µm'});
  }
  const value=String(row[field]??'');
  if(value && !options.some(o=>o.value===value)) options.push({value,label:value});
  return options;
}
