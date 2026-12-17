import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import type { RobotSceneController } from '../aframe/RobotSceneController';
import type { AnalysisReport, SuggestedPart } from '../types/analysis';
import type { ComponentMap, InspectionState, ModelState, NodeInfo, RenderStats, SelectedObject, XRState } from '../types/viewer';
import { analysisApi } from '../services/analysis';
import { sceneReport } from '../services/sceneReport';
import { partPaths, reportMapping } from '../services/sceneMappings';
import { modelAssets } from '../services/modelAssets';
import { RobotViewer } from './LazyRobotViewer';
import { CoverageDetails, ReportView } from './ReportView';
import { MoreOptions, OptionSection, useMoreState, type MoreState } from './MoreOptions';
import { ComponentInspector } from './ComponentInspector';
import { BindingDialog } from './BindingDialog';
import { Button } from './ui/button';
import { ErrorNotice } from './LogWorkspace';
import { ArrowUp } from 'lucide-react';
import { Link } from 'react-router-dom';
import { AskAboutIssue } from './AskAboutIssue';
import type { ShownPart } from '../hooks/useAskAgent';
import { useAIDefault } from '../hooks/useAI';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from './ui/empty';
import type { IntakeControls } from '../hooks/useIntake';
import { CadStatus } from './ReviewSetup';
import { keptFindings } from '../lib/decisions';
import { useDecisions } from '../hooks/useDecisions';
import { HeadsetConnection } from './HeadsetAccess';
import { TitleBlock } from './TitleBlock';
import { CadMapPanel } from './CadMapPanel';

/** `children` are the log's own options. They join the robot tools and coverage under one "More options" row. */
export function ReportRobot({
  report,
  modelAssetId,
  intake,
  more,
  children,
}: {
  report: AnalysisReport;
  modelAssetId?: string | null;
  intake?: IntakeControls;
  more?: MoreState;
  children?: ReactNode;
}) {
  const ownMore = useMoreState();
  const client = useQueryClient();
  const [parameters, setParameters] = useSearchParams();
  const controller = useRef<RobotSceneController | null>(null);
  const modelRegion = useRef<HTMLDivElement | null>(null);
  const reportRegion = useRef<HTMLDivElement | null>(null);
  const applied = useRef('');

  const grid = useRef<HTMLDivElement | null>(null);

  // Manage user decisions (problems vs not a problem)
  const { aside, decide } = useDecisions(report.id);
  const activeReport = useMemo(() => keptFindings(report, aside), [report, aside]);

  const [model, setModel] = useState<ModelState>({ kind: 'loading', message: 'Opening your robot...' });
  const [xr, setXR] = useState<XRState>({ kind: 'checking' });
  const [nodes, setNodes] = useState<NodeInfo[]>([]);
  const ai = useAIDefault();
  const [map, setMap] = useState<ComponentMap | null>(null);
  const [selection, setSelection] = useState<SelectedObject | null>(null);
  const [inspection, setInspection] = useState<InspectionState>({ isolated: false, hiddenMeshes: 0, quality: 'balanced' });
  const [stats, setStats] = useState<RenderStats | null>(null);
  const [partsOpen, setPartsOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [binding, setBinding] = useState<number | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [atTime, setAtTime] = useState<number | null>(null);

  const assetId = report.model_asset_id ?? modelAssetId ?? null;
  const asset = useQuery({
    queryKey: ['model-asset', assetId],
    enabled: Boolean(assetId),
    queryFn: ({ signal }) => {
      if (!assetId) throw new Error('Choose a CAD model.');
      return modelAssets.get(assetId, signal);
    },
  });
  const identity = useQuery({
    queryKey: ['robot-model', assetId],
    queryFn: ({ signal }) => analysisApi.model(signal, assetId),
    refetchInterval: 10000,
  });
  const revisions = useQuery({
    queryKey: ['robot-revisions', report.session_id],
    queryFn: ({ signal }) => analysisApi.revisions(report.session_id, signal),
  });

  const kind = model.kind === 'ready' ? model.modelKind : null;
  const mapping = map && kind && identity.data && identity.data.kind === kind
    ? reportMapping({ report: activeReport, map, nodes, kind, fingerprint: identity.data.fingerprint })
    : null;
  const scene = sceneReport(activeReport, mapping?.confirmed ?? false, atTime, mapping?.suggested ?? false);
  const active = activeReport.findings.find(item => item.id === parameters.get('finding')) ?? activeReport.findings[0];

  useEffect(() => {
    if (!mapping || !map || !kind || !identity.data) return;
    const signature = `${report.id}:${kind}:${identity.data.fingerprint}:${map.cad_hierarchy_key}`;
    if (applied.current === signature) return;
    applied.current = signature;
    controller.current?.setComponentMap(mapping.map, { persist: false });
  }, [mapping, map, kind, identity.data, report.id]);

  useEffect(() => {
    if (!kind || !mapping || !active) return;
    const id = mapping.confirmed && active.components.length
      ? active.components[0]?.id
      : mapping.suggested
      ? active.suggested_parts[0]?.id
      : null;
    if (id) controller.current?.selectComponent(id);
    else controller.current?.clearSelection();
  }, [kind, mapping?.confirmed, mapping?.suggested, active]);

  const sceneId = scene.findings.find(item => item.id.split('::')[0] === active?.id)?.id ?? null;
  // The 3D view arrives after the page, so showing a finding also waits for the model kind it reports.
  useEffect(() => {
    controller.current?.showFinding(sceneId);
  }, [sceneId, kind]);

  const confirm = useMutation({
    mutationFn: async ({ findingId, part }: { findingId: string; part: SuggestedPart }) => {
      if (!map || !kind || !identity.data || report.model_context?.fingerprint !== identity.data.fingerprint) {
        throw new Error('The robot model changed. Review the log again before marking this location.');
      }
      const finding = report.findings.find(item => item.id === findingId);
      const paths = partPaths(part, nodes, kind);
      if (!finding || !paths.length) {
        throw new Error('This part is not visible in the loaded model. Choose another part or open your team CAD.');
      }
      const componentId = `confirmed_${part.id}`;
      const latest = revisions.data?.[0];
      const previous = latest?.model_fingerprint === identity.data.fingerprint && latest.hierarchy_key === map.cad_hierarchy_key ? latest : null;
      const components = new Map([...map.components.filter(item => !item.id.startsWith('ai_')), ...(previous?.components ?? [])].map(item => [item.id, item]));
      components.set(componentId, {
        id: componentId,
        name: part.name.slice(0, 120),
        cad_paths: kind === 'cad' ? paths : [],
        placeholder_paths: kind === 'placeholder' ? paths : [],
      });
      if (!finding.evidence.some(item => item.signal_id === part.signal_id)) {
        throw new Error("The suggested signal is not in this finding's evidence. Review the log again.");
      }
      const signalIds = new Set([part.signal_id]);
      const saved = await analysisApi.saveRevision(report.session_id, {
        model_asset_id: assetId,
        name: 'Confirmed robot locations',
        model_fingerprint: identity.data.fingerprint,
        hierarchy_key: map.cad_hierarchy_key ?? 'placeholder',
        components: [...components.values()].map(({ id, name, cad_paths, placeholder_paths }) => ({ id, name, cad_paths, placeholder_paths })),
        bindings: [
          ...(previous?.bindings ?? []).filter(item => !signalIds.has(item.signal_id)),
          ...[...signalIds].map(signal_id => ({
            signal_id,
            component_id: componentId,
            meaning: 'context',
            semantics: 'unknown',
            unit: null,
            threshold: null,
            minimum_duration_ms: 250,
            minimum_samples: 2,
          } satisfies NonNullable<Parameters<typeof analysisApi.saveRevision>[1]['bindings']>[number])),
        ],
      });
      return analysisApi.run(report.session_id, { revision_id: saved.id, based_on_report_id: report.id, model_asset_id: assetId, allow_external: false }, crypto.randomUUID());
    },
    onSuccess: job => {
      setJobId(job.id);
      void client.invalidateQueries({ queryKey: ['robot-revisions', report.session_id] });
    },
  });

  const recheck = useMutation({
    mutationFn: (id: string) =>
      analysisApi.run(report.session_id, { revision_id: id, model_asset_id: assetId, allow_external: false }, crypto.randomUUID()),
    onSuccess: job => setJobId(job.id),
  });

  const job = useQuery({
    queryKey: ['location-check', jobId],
    enabled: jobId !== null,
    queryFn: ({ signal }) => {
      if (!jobId) throw new Error('No location check is running.');
      return analysisApi.job(jobId, signal);
    },
    refetchInterval: query =>
      query.state.data?.status === 'queued' || query.state.data?.status === 'processing' ? 800 : false,
  });

  useEffect(() => {
    if (job.data?.status === 'failed' || job.data?.status === 'cancelled') {
      setNotice(job.data.message ?? 'The location could not be saved. Your previous report is still available.');
      setJobId(null);
      return;
    }
    if (!job.data?.report_id) return;
    const id = job.data.report_id;
    void client.invalidateQueries({ queryKey: ['analysis-reports', report.session_id] });
    setParameters(
      previous => {
        const next = new URLSearchParams(previous);
        next.set('report', id);
        return next;
      },
      { replace: true }
    );
    setJobId(null);
  }, [job.data, client, report.session_id, setParameters]);

  function select(id: string) {
    const findingId = id.split('::')[0] ?? id;
    setParameters(
      previous => {
        const next = new URLSearchParams(previous);
        next.set('report', report.id);
        next.set('finding', findingId);
        return next;
      },
      { replace: true }
    );
  }

  function showLocation(id: string) {
    controller.current?.selectComponent(id, true);
    if (window.matchMedia('(max-width: 900px)').matches) {
      modelRegion.current?.focus({ preventScroll: true });
      modelRegion.current?.scrollIntoView({ block: 'start', behavior: 'instant' });
    }
  }

  function previewPart(part: SuggestedPart) {
    showLocation(part.id);
  }

  // A part the answer names is found by its original CAD node, so any part of the robot can be shown.
  function showAnswerPart(part: ShownPart) {
    const node = part.node_id == null ? undefined : nodes.find(item => item.sourceNodeId === part.node_id);
    if (node) controller.current?.selectNode(node.path);
    else showLocation(part.part_id);
    if (window.matchMedia('(max-width: 900px)').matches) modelRegion.current?.scrollIntoView({ block: 'start', behavior: 'instant' });
  }

  function returnToFinding() {
    reportRegion.current?.focus({ preventScroll: true });
    reportRegion.current?.scrollIntoView({ block: 'start', behavior: 'instant' });
  }

  const filtered = atTime === null
    ? activeReport
    : { ...activeReport, findings: activeReport.findings.filter(item => item.start_us <= atTime && item.end_us >= atTime) };

  const editableMap = map ? { ...map, components: map.components.filter(item => !item.id.startsWith('ai_')) } : null;
  const editableSelection = selection?.componentId?.startsWith('ai_') ? { ...selection, componentId: null } : selection;

  return (
    <section className="report-robot" aria-label="Robot analysis results">
      {identity.error && <ErrorNotice error={identity.error} title="The robot model could not be checked" onRetry={() => { void identity.refetch(); }} />}
      {asset.error && <ErrorNotice error={asset.error} title="The report's CAD could not be opened" onRetry={() => { void asset.refetch(); }} />}
      {revisions.error && <ErrorNotice error={revisions.error} title="Saved part assignments could not be loaded" onRetry={() => { void revisions.refetch(); }} />}
      {confirm.error && <ErrorNotice error={confirm.error} />}
      {recheck.error && <ErrorNotice error={recheck.error} title="The assignment was saved, but checks could not start" onRetry={() => { if (recheck.variables) recheck.mutate(recheck.variables); }} />}
      {job.error && <ErrorNotice error={job.error} title="The saved location could not be checked" onRetry={() => { void job.refetch(); }} />}
      {(confirm.isPending || recheck.isPending || (jobId && (job.data?.status === 'queued' || job.data?.status === 'processing'))) && (
        <p role="status" className="log-hint">Saving the confirmed location...</p>
      )}
      {job.data?.status === 'failed' && (
        <p role="alert" className="log-hint">{job.data.message ?? 'The location could not be saved. Your previous report is still available.'}</p>
      )}

      <div className="robot-results-grid" ref={grid}>
        <div className="report-details" ref={reportRegion} role="group" aria-label="Finding details" tabIndex={-1}>
          <ReportView
            report={filtered}
            selectedId={parameters.get('finding')}
            onSelect={select}
            showRobotLink={false}
            showCoverage={false}
            timeFiltered={atTime !== null}
            onAssign={setBinding}
            onPreviewPart={previewPart}
            onShowLocation={showLocation}
            onConfirmPart={(findingId, part) => confirm.mutate({ findingId, part })}
            ask={ai.data?.state === 'ready' ? findingId => <AskAboutIssue sessionId={report.session_id} reportId={report.id} findingId={findingId}
              aiName={ai.data?.connection?.name ?? null} onShow={showAnswerPart} /> : undefined}
            confirming={confirm.isPending || Boolean(jobId) || !revisions.data || !kind || !mapping?.suggested}
            aside={report.findings.filter(item => aside.has(item.id))}
            onSetAside={findingId => decide.mutate({ findingId, problem: false })}
            onRestore={findingId => decide.mutate({ findingId, problem: true })}
          />
        </div>

        <div className="robot-result-model" ref={modelRegion} role="group" aria-label="Robot CAD view" tabIndex={-1}>
          <Button className="return-to-finding" variant="ghost" onClick={returnToFinding}>
            <ArrowUp data-icon="inline-start" />Back to finding
          </Button>
          {notice && <p role="status" className="log-hint model-notice">{notice}</p>}
          {(!assetId || asset.data) && (assetId || identity.data?.kind === 'cad' || report.sample_data) ? (
            <RobotViewer
              controllerRef={controller}
              report={scene}
              scenarios={[]}
              connection={identity.error ? 'disconnected' : 'connected'}
              busy={confirm.isPending || Boolean(jobId)}
              mode="review"
              calloutNumber={(() => {
                const index = activeReport.findings.findIndex(item => item.id === active?.id);
                const located = active && [...active.components, ...active.suggested_parts].some(part => part.id === selection?.componentId);
                return located && index >= 0 ? index + 1 : undefined;
              })()}
              selectionCaption={
                mapping?.suggested && active?.suggested_parts.some(part => part.id === selection?.componentId)
                  ? 'Suggested location · not confirmed'
                  : mapping?.confirmed && active?.components.some(component => component.id === selection?.componentId)
                  ? 'Confirmed location'
                  : undefined
              }
              source={asset.data ? { modelUrl: asset.data.model_url, mappingUrl: asset.data.mapping_url } : undefined}
              modelState={model}
              selection={selection}
              inspection={inspection}
              stats={stats}
              onInspection={setInspection}
              onPerformance={setStats}
              onModelState={value => {
                if (value.kind === 'loading') applied.current = '';
                setModel(value);
              }}
              onSelection={setSelection}
              onXRState={setXR}
              onNotice={setNotice}
              onHierarchy={(value, nextMap) => {
                setNodes(value);
                setMap(nextMap);
              }}
              onScenario={() => undefined}
              onClearFaults={() => undefined}
              onFault={select}
            />
          ) : assetId && asset.isPending ? (
            <p className="empty-model" role="status">Opening your CAD model...</p>
          ) : (
            <Empty className="empty-model">
              <EmptyHeader>
                <EmptyTitle>See it on your robot</EmptyTitle>
                <EmptyDescription>Add your 3D robot model once. AI can suggest where to look. Your log can be reviewed without it.</EmptyDescription>
              </EmptyHeader>
              {intake && <CadStatus intake={intake} />}
            </Empty>
          )}
          {active?.suggested_parts.length && !active.components.length ? (
            <p className="suggestion-caption">
              {model.kind === 'loading' || identity.isPending || (assetId !== null && asset.isPending)
                ? 'Opening the matching CAD to show this suggested location...'
                : mapping?.suggested
                ? 'Blue marks a suggested part. AI matches part names to the log; it cannot verify physical wiring.'
                : 'This suggested location is not available on the loaded model. Review the log again after opening the matching CAD.'}
            </p>
          ) : null}
          {report.sample_data && report.model_context?.kind === 'placeholder' && (
            <p className="log-hint">This is the practice robot. Its highlighted locations do not describe your team's physical robot.</p>
          )}
        </div>
      </div>

      <MoreOptions state={more ?? ownMore}>
        <OptionSection title="More view tools">
          <div className="log-actions">
            <Button variant="outline" aria-expanded={partsOpen} aria-controls="report-part-browser" onClick={() => setPartsOpen(value => !value)}>
              Find a part
            </Button>
            <Button
              variant="outline"
              disabled={xr.kind !== 'available' || model.kind !== 'ready'}
              title={xr.kind === 'unavailable' ? xr.reason : 'Open immersive VR'}
              onClick={() => { void controller.current?.enterVR(); }}
            >
              Enter VR
            </Button>
          </div>
          {partsOpen && (
            <div id="report-part-browser">
              <ComponentInspector
                nodes={nodes}
                map={editableMap}
                selection={editableSelection}
                findings={scene.findings.flatMap(item => (item.component_id ? [{ ...item, component_id: item.component_id }] : []))}
                isCAD={kind === 'cad'}
                onChangeMap={value => controller.current?.setComponentMap(value)}
                onRestoreMap={() => controller.current?.restoreConfiguredMap()}
                onSelectNode={path => controller.current?.selectNode(path)}
                onSelectComponent={id => controller.current?.selectComponent(id)}
                onFocus={() => controller.current?.focusSelection()}
                onClear={() => controller.current?.clearSelection()}
              />
            </div>
          )}
          {intake && (assetId || report.sample_data) && (
            <details className="result-model-settings">
              <summary>{assetId ? 'Change robot model' : 'Use your own robot model'}</summary>
              <CadStatus intake={intake} />
            </details>
          )}
          {assetId && (
            <OptionSection title="How Debrief reads your robot">
              <CadMapPanel assetId={assetId} />
            </OptionSection>
          )}
          <div className="time-filter">
            <label htmlFor="results-time">Show findings at a robot time</label>
            <input
              id="results-time"
              type="range"
              min={0}
              max={Math.max(...report.findings.map(item => item.end_us), 1)}
              value={atTime ?? 0}
              aria-valuetext={atTime === null ? 'All findings' : `${atTime / 1_000_000} seconds`}
              onChange={event => setAtTime(Number(event.target.value))}
            />
            <Button variant="ghost" onClick={() => setAtTime(null)}>Show all times</Button>
          </div>
        </OptionSection>
        <OptionSection title="View in a headset">
          {assetId || identity.data?.kind === 'cad' ? <>
            <HeadsetConnection active={(more ?? ownMore).open} reportId={report.id} />
            <p>Over USB, this report opens directly. Over Wi-Fi, after pairing, choose <strong>{report.filename}</strong> from saved reports. Then select Enter VR. Suggested locations still need checking on the physical robot.</p>
            <Button variant="outline" asChild><Link to={`/headset?report=${encodeURIComponent(report.id)}`}>Preview on this computer</Link></Button>
          </> : <p>Add your robot model first. The headset shows each finding on your robot, so it needs the model.</p>}
        </OptionSection>
        <OptionSection title="Review coverage and report details">
          <TitleBlock report={report} />
          <CoverageDetails report={report} />
        </OptionSection>
        {children}
      </MoreOptions>

      {binding !== null && editableMap && kind && (
        <BindingDialog
          sessionId={report.session_id}
          modelAssetId={assetId}
          map={editableMap}
          modelKind={kind}
          selection={editableSelection}
          initialSignalId={binding}
          onClose={() => setBinding(null)}
          onChangeMap={value => controller.current?.setComponentMap(value)}
          onSaved={value => {
            setBinding(null);
            recheck.mutate(value.id);
            void client.invalidateQueries({ queryKey: ['robot-revisions'] });
          }}
        />
      )}
    </section>
  );
}
