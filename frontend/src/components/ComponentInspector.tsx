import { useMemo, useState } from 'react';
import { Check, ChevronRight, Copy, Crosshair, Focus, Layers, Search, X } from 'lucide-react';
import type { Finding } from '../types/diagnostics';
import type { ComponentMap, NodeInfo, SelectedObject } from '../types/viewer';
import { TeamComponentSetup } from './TeamComponentSetup';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';

export function ComponentInspector({ nodes, map, selection, findings, isCAD, onSelectNode, onSelectComponent, onFocus, onClear, onChangeMap, onRestoreMap }: {
  nodes: NodeInfo[]; map: ComponentMap | null; selection: SelectedObject | null; findings: Finding[];
  isCAD: boolean; onChangeMap: (map: ComponentMap) => void; onRestoreMap: () => void;
  onSelectNode: (path: string) => void; onSelectComponent: (id: string) => void; onFocus: () => void; onClear: () => void;
}) {
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<'components' | 'hierarchy'>('components');
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const filtered = useMemo(() => nodes.filter(node => `${node.name} ${node.path}`.toLowerCase().includes(query.toLowerCase())), [nodes, query]);
  const components = map?.components.filter(candidate => `${candidate.name} ${candidate.id}`.toLowerCase().includes(query.toLowerCase())) ?? [];
  const component = map?.components.find(candidate => candidate.id === selection?.componentId);
  const associated = findings.filter(finding => finding.component_id === selection?.componentId);
  async function copyPath() {
    if (!selection) return;
    try { await navigator.clipboard.writeText(selection.path); setCopied(true); setCopyError(null); window.setTimeout(() => setCopied(false), 1600); }
    catch { setCopyError('Clipboard unavailable. Select and copy the path below.'); }
  }
  return <section className="inspector-panel panel" aria-label="Component inspector">
    <div className="panel-heading"><div className="flex items-center gap-2"><Layers size={18} /><h2>Component inspector</h2></div>
      <span className="quiet-text">{nodes.length.toLocaleString()} hierarchy nodes</span></div>
    <div className="inspector-layout">
      <Tabs className="component-browser" value={tab} onValueChange={value => { if (value === 'components' || value === 'hierarchy') setTab(value); }}>
        <TabsList className="w-full" aria-label="Model browsing mode">
          <TabsTrigger value="components">Logical components</TabsTrigger>
          <TabsTrigger value="hierarchy">CAD hierarchy</TabsTrigger>
        </TabsList>
        <label className="search-box"><Search size={15} /><input type="search" aria-label="Search components or CAD hierarchy"
          placeholder={tab === 'components' ? 'Find a component...' : 'Search part names or paths...'} value={query} onChange={event => setQuery(event.target.value)} /></label>
        <TabsContent value="components" className="node-list">
          {components.map(candidate =>
            <button key={candidate.id} className={`node-item ${selection?.componentId === candidate.id ? 'selected' : ''}`} onClick={() => onSelectComponent(candidate.id)}>
              <Crosshair size={15} /><span>{candidate.name}<small>{candidate.subsystem}</small></span>
              {findings.some(finding => finding.component_id === candidate.id) && <i className={`status-dot ${findings.some(finding => finding.component_id === candidate.id && finding.severity === 'critical') ? 'red' : 'amber'}`} />}
              <ChevronRight size={14} /></button>)}
          {components.length === 0 && <p className="list-note">{query ? 'No components match. Try another name or browse the CAD hierarchy.' : 'Components will appear when the robot finishes loading.'}</p>}
        </TabsContent>
        <TabsContent value="hierarchy" className="node-list">
          {filtered.slice(0, 200).map(node => <button key={node.path} title={node.path} className={`node-item hierarchy-item ${selection?.path === node.path ? 'selected' : ''}`}
              onClick={() => onSelectNode(node.path)} style={{ paddingLeft: 12 + Math.min(node.depth, 5) * 12 }}>
              <span className="node-glyph">{node.isMesh ? '◆' : '◇'}</span><span>{node.name}</span><ChevronRight size={13} /></button>)}
          {filtered.length > 200 && <p className="list-note">Showing 200 of {filtered.length.toLocaleString()} nodes. Search to narrow the list.</p>}
          {filtered.length === 0 && <p className="list-note">No matching CAD nodes.</p>}
        </TabsContent>
      </Tabs>
      <div className="component-detail" aria-live="polite">
        {selection ? <>
          <div className="selected-component-heading"><div><p className="quiet-text">Selected component</p><h3>{component?.name ?? selection.name}</h3></div>
            <button className="icon-button" aria-label="Clear selection" onClick={onClear}><X size={17} /></button></div>
          <div className="component-metadata"><span>Component ID</span><code>{selection.componentId ?? 'Unmapped CAD part'}</code>
            <span>Selected meshes</span><strong>{selection.meshCount}</strong><span>Active findings</span><strong>{associated.length}</strong></div>
          <p>{component?.description ?? 'Assign this part to a logical component using Team component setup below.'}</p>
          {component && <p className="mapping-note">{component.mapping_note}</p>}
          <div className="path-heading"><span>CAD hierarchy path</span><button className="text-button" onClick={() => { void copyPath(); }}>
            {copied ? <Check size={13} /> : <Copy size={13} />}{copied ? 'Copied' : 'Copy path'}</button></div>
          <code className="cad-path">{selection.path}</code>
          {copyError && <p role="status" className="text-warning-ink">{copyError}</p>}
          <button className="button focus-button" onClick={onFocus}><Focus size={15} />Focus component</button>
        </> : <div className="inspector-empty"><Crosshair size={27} /><h3>Explore the robot, part by part</h3>
          <p>Click a mesh in the viewer or select a logical component. Browse the CAD hierarchy to find paths for your component map.</p></div>}
      </div>
    </div>
    {map && <TeamComponentSetup map={map} nodes={nodes} selection={selection} isCAD={isCAD} onChange={onChangeMap} onRestore={onRestoreMap} />}
  </section>;
}
