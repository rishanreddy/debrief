import { useState } from 'react';
import { Download, Link, RotateCcw, X } from 'lucide-react';
import { assignCADPath } from '../aframe/mappingPreferences';
import type { ComponentMap, NodeInfo, SelectedObject } from '../types/viewer';

export function TeamComponentSetup({ map, nodes, selection, isCAD, onChange, onRestore }: {
  map: ComponentMap; nodes: NodeInfo[]; selection: SelectedObject | null; isCAD: boolean;
  onChange: (map: ComponentMap) => void; onRestore: () => void;
}) {
  const [targetId, setTargetId] = useState('intake_motor');
  const [message, setMessage] = useState<string | null>(null);
  const target = map.components.find(component => component.id === targetId) ?? map.components[0];
  const mappedCount = map.components.filter(component => nodes.some(node => node.isMesh && node.componentIds.includes(component.id))).length;
  function download() {
    const url = URL.createObjectURL(new Blob([`${JSON.stringify(map, null, 2)}\n`], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = 'component-map.json';
    document.body.append(link); link.click(); link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setMessage('Replace the component-map.json beside your robot folder to share these assignments. Reload other browsers after saving it.');
  }
  return <details className="team-setup">
    <summary>Team component setup <span>{isCAD ? `${mappedCount} / ${map.components.length} components mapped` : 'Open Robot CAD to configure'}</span></summary>
    <div className="team-setup-content">
      <p>Choose a part or assembly in the CAD hierarchy, choose its role, then assign it. Repeat to include several parts in one component. Changes apply to desktop and VR immediately.</p>
      {!isCAD ? <p>Switch to Robot CAD to configure your team's model. The demo robot already has its own assignments.</p> : <>
        <div className="cad-orientation"><span>CAD orientation</span>
          {(['X', 'Y', 'Z'] satisfies string[]).map((axis, index) => <button key={axis} className="button" onClick={() => {
            const rotation: ComponentMap['model_rotation_degrees'] = [
              map.model_rotation_degrees[0] + (index === 0 ? 90 : 0),
              map.model_rotation_degrees[1] + (index === 1 ? 90 : 0),
              map.model_rotation_degrees[2] + (index === 2 ? 90 : 0),
            ];
            onChange({ ...map, model_rotation_degrees: rotation });
            setMessage('Display orientation updated. The original CAD file is unchanged.');
          }}>Rotate {axis} 90°</button>)}
          <button className="text-button" onClick={() => onChange({ ...map, model_rotation_degrees: [0, 0, 0] })}>Reset orientation</button>
        </div>
        <div className="mapping-assignment">
          <label>Component role<select aria-label="Component role" value={target?.id ?? ''} onChange={event => { setTargetId(event.target.value); setMessage(null); }}>
            {map.components.map(component => <option key={component.id} value={component.id}>{component.name}</option>)}
          </select></label>
          <button className="button" disabled={!selection || !target} onClick={() => {
            if (!selection || !target) return;
            onChange(assignCADPath(map, target.id, selection.path));
            setMessage(`Assigned ${selection.name} to ${target.name}.`);
          }}><Link size={15} />Assign selected part</button>
        </div>
        <p className="quiet-text">{selection ? `Selected: ${selection.name}. An assembly includes its descendant meshes.` : 'Select a CAD part above to assign it.'}</p>
        {target && <div className="assigned-paths" aria-label={`Assigned paths for ${target.name}`}>
          <div className="path-heading"><span>{target.name} <code>{target.id}</code></span>
            <button className="text-button" disabled={!target.cad_paths.length} onClick={() => {
              onChange({ ...map, components: map.components.map(component => component.id === target.id ? { ...component, cad_paths: [] } : component) });
              setMessage(`Cleared assignments for ${target.name}.`);
            }}>Clear this role</button></div>
          {target.cad_paths.length === 0 ? <p className="quiet-text">No parts assigned. Assign a part before simulating this component's failure.</p>
            : target.cad_paths.map(path => <div key={path} className="assigned-path"><code>{path}</code>
              <button className="icon-button" aria-label={`Remove assignment ${path}`} onClick={() => {
                onChange({ ...map, components: map.components.map(component => component.id === target.id
                  ? { ...component, cad_paths: component.cad_paths.filter(candidate => candidate !== path) } : component) });
                setMessage('Assignment removed.');
              }}><X size={15} /></button></div>)}
        </div>}
        <div className="mapping-actions"><button className="button" onClick={download}><Download size={15} />Download mapping</button>
          <button className="text-button" onClick={() => { onRestore(); setMessage('Restored the mapping from component-map.json.'); }}><RotateCcw size={13} />Restore file mapping</button></div>
        <p className="quiet-text">Assignments stay in this browser for this model's hierarchy. Download the mapping and put it in the project to use it on other computers or Quest. Keep the component IDs so the demo scenarios still match.</p>
      </>}
      {message && <p role="status" className="mapping-message">{message}</p>}
    </div>
  </details>;
}
