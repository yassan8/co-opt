import { getActiveAnalysisSetId, type Configuration } from '../../data/table-configuration';

export function zoneSources(config:Record<string,any>|undefined, fallback:Record<string,any>[]=[]) {
  if(!config?.sourceSets?.length)return config?.source??fallback;
  const sets=config.sourceSets as NonNullable<Configuration['sourceSets']>;
  const sourceId=getActiveAnalysisSetId('source',config as Configuration);
  const active=sets.find(set=>set.id===sourceId);
  return active?.rows??config?.source??sets[0]?.rows??fallback;
}
