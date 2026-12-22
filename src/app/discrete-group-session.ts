import { previewCandidates, registerCandidates, type CandidateReport } from '../../data/candidate-preview';
import { type RuleEdit } from '../../data/candidate-schema';
import { groupSearchSettings, type GroupSearchSettings } from '../../optimization/discrete-search';
import { getActiveConfiguration, type Configuration } from '../../data/table-configuration';
import { selectedGroups, withDiscreteGroups } from '../../data/discrete-groups';
import { generateCandidates, type GenerationPlan } from '../../data/discrete-generation';
import { groupCsv, parseGroupCsv, type DiscreteGroup } from '../../data/discrete-table';
import { commitSubsystemChange, lensProjectRevision } from './configuration-lens-session';
import { uiText } from '../shared/ui-language';

export function groupRevision(config: Configuration) {
  return JSON.stringify([lensProjectRevision(),config.id,config.opticalSubsystems,config.discreteGroups,config.discreteSearch]);
}

export function commitGroupTables(revision: string, groups: DiscreteGroup[], search?:Partial<GroupSearchSettings>) {
  commitSubsystemChange(project=>{
    const i=project.configurations.findIndex(c=>String(c.id)===String(project.activeConfigId));
    const active=project.configurations[i];
    if (!active || groupRevision(active)!==revision)
      throw Error('編集中に光学系が変更されました。取消で再読込してください。 / Stale prescription');
    const next=withDiscreteGroups(active,groups);
    if (!groups.length) delete next.discreteSearch;
    else if (search) next.discreteSearch=groupSearchSettings(search);
    project.configurations[i]=next;
  },uiText('Discrete variable groups'));
}

type TableEdit = {
  groups?: DiscreteGroup[];
  csv?: {id:string; text:string; enabled?:boolean; current?:string};
  generator?: RuleEdit;
  generate?: GenerationPlan & {id:string};
  choose?: Record<string,string>;
  exportCsv?: string;
  search?: Partial<GroupSearchSettings>;
};

// Workflow commands and the table editor commit exactly one undo transaction.
export async function groupCommand(step: TableEdit) {
  const active=getActiveConfiguration();
  const revision=groupRevision(active);
  let preview:CandidateReport|undefined;
  let groups=step.groups??active.discreteGroups??[];
  if (step.csv) {
    const {id,text,current,enabled}=step.csv;
    const table=parseGroupCsv(text,id,current,enabled);
    const index=groups.findIndex(g=>g.id===id);
    groups=index<0?[...groups,table]:groups.map((g,i)=>i===index?table:g);
  }
  if (step.generate) {
    const {id,...plan}=step.generate;
    const index=groups.findIndex(g=>g.id===id);
    if (index<0) throw Error('Unknown group '+id);
    groups=groups.map((g,i)=>i===index?generateCandidates(g,plan):g);
  }
  if (step.generator) {
    const {id,previewOnly,acceptPartial}=step.generator;
    const index=groups.findIndex(g=>g.id===id);
    if (index<0) throw Error('Unknown group '+id);
    const table=groups[index];
    const plan=step.generator.rules??table.generator;
    if (!plan) throw Error('No candidate generation rules for '+id);
    preview=await previewCandidates(table,plan);
    if (previewOnly) {
      if (step.choose || step.search) throw Error('Preview cannot commit choices or settings');
      const generated=preview.rows.length?registerCandidates(table,plan,preview,true):undefined;
      return {configurationId:active.id,preview,groups:generated?[generated]:[],
        csv:generated && step.exportCsv===id?groupCsv(generated):undefined,applied:false};
    }
    const result=registerCandidates(table,plan,preview,acceptPartial);
    groups=groups.map((g,i)=>i===index?result:g);
  }
  if (step.choose) groups=selectedGroups(groups,step.choose);
  const out=step.exportCsv && groups.find(g=>g.id===step.exportCsv);
  if (step.exportCsv && !out) throw Error('Unknown group '+step.exportCsv);
  const csv=out?groupCsv(out):undefined;
  if (step.search && !groups.length) throw Error('No groups in this configuration');
  if (step.groups || step.csv || step.generate || step.generator || step.choose || step.search)
    commitGroupTables(revision,groups,step.search?{...active.discreteSearch,...step.search}:undefined);
  return {configurationId:active.id,groups,csv,search:getActiveConfiguration().discreteSearch,
    ...(preview?{preview,applied:true}:{})};
}
