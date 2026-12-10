import { componentMapSchema, type ComponentMap } from '../types/viewer';

// Not a security identifier. Two hashes scope browser preferences to a URL and
// its named hierarchy, rather than carrying one team's mapping to another CAD.
export function mappingStorageKey(url: string, paths: Iterable<string>): string {
  const signature = JSON.stringify([url, [...paths].sort()]);
  let first = 2166136261;
  let second = 5381;
  for (let i = 0; i < signature.length; i++) {
    const code = signature.charCodeAt(i);
    first = Math.imul(first ^ code, 16777619);
    second = Math.imul(second, 33) ^ code;
  }
  return `robodiag.mapping.v1.${(first >>> 0).toString(16)}.${(second >>> 0).toString(16)}`;
}

export function readMappingPreference(value: string | null): ComponentMap | null {
  if (!value) return null;
  try {
    const data: unknown = JSON.parse(value);
    const parsed = componentMapSchema.safeParse(data);
    return parsed.success ? parsed.data : null;
  } catch { return null; }
}

export function assignCADPath(map: ComponentMap, componentId: string, path: string): ComponentMap {
  return { ...map, components: map.components.map(component => component.id === componentId
    ? { ...component, cad_paths: [...new Set([...component.cad_paths, path])],
      mapping_note: 'Assigned in team component setup. Confirm the physical role before connecting real telemetry.' }
    : component) };
}

/** A supplied robot profile must not tilt or assign an unrelated team's CAD. */
export function scopeComponentMap(map: ComponentMap, hierarchyKey: string): ComponentMap {
  if (!map.cad_hierarchy_key || map.cad_hierarchy_key === hierarchyKey) return map;
  return { ...map, cad_hierarchy_key: hierarchyKey, model_rotation_degrees: [0, 0, 0],
    components: map.components.map(component => ({ ...component, cad_paths: [],
      mapping_note: 'No CAD parts assigned for this model. Use Team component setup to choose their physical roles.' })) };
}
