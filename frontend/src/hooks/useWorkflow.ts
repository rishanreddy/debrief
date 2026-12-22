import { useQuery } from '@tanstack/react-query';
import { analysisApi } from '../services/analysis';
import { headsetApi } from '../services/headset';
import { modelAssets } from '../services/modelAssets';

/**
 * What the team has done so far, which decides the steps that open. Step 2 needs a checked log. Step 3
 * (the headset) also needs the robot model the findings are shown on. While either is missing, both
 * are asked again every few seconds, so a step opens as soon as the work behind it is done.
 */
export function useWorkflow() {
  const reports = useQuery({
    queryKey: ['headset-reports'], queryFn: ({ signal }) => headsetApi.reports(signal),
    refetchInterval: query => query.state.data?.length ? false : 3000,
  });
  // A model the team added is kept with its saved data, so it is still there after an update.
  const uploaded = useQuery({
    queryKey: ['model-choice'], queryFn: ({ signal }) => modelAssets.current(signal),
    refetchInterval: query => query.state.data?.asset ? false : 3000,
  });
  // A model can also be placed in the app's models folder by whoever installed it.
  const installed = useQuery({
    queryKey: ['robot-model'], queryFn: ({ signal }) => analysisApi.model(signal),
    refetchInterval: query => uploaded.data?.asset || query.state.data?.kind === 'cad' ? false : 3000,
  });
  const latest = reports.data?.[0] ?? null;
  const hasModel = Boolean(uploaded.data?.asset) || installed.data?.kind === 'cad'
    || Boolean(reports.data?.some(report => report.model_asset_id));
  const vrNeeds = !latest ? 'Check a log first' : !hasModel ? 'Add your robot model first' : null;
  return { latest, vrNeeds, hasModel, pending: reports.isPending || uploaded.isPending || installed.isPending };
}
