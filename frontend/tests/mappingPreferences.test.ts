import { describe, expect, it } from 'vitest';
import { assignCADPath, mappingStorageKey, readMappingPreference, scopeComponentMap } from '../src/aframe/mappingPreferences';
import { resolveMapping } from '../src/aframe/mapping';
import { componentMapSchema } from '../src/types/viewer';

const map = componentMapSchema.parse({ version: 1, model_rotation_degrees: [0, 0, 0], components: [
  { id: 'intake_motor', name: 'Intake motor', subsystem: 'Intake', description: '', cad_paths: [], placeholder_paths: ['Demo/Motor'], mapping_note: '' },
  { id: 'drive_encoder', name: 'Encoder', subsystem: 'Sensors', description: '', cad_paths: [], placeholder_paths: [], mapping_note: '' },
] });

describe('team component assignments', () => {
  it('assigns an assembly and separate controller while preserving other roles and placeholder paths', () => {
    const assigned = assignCADPath(assignCADPath(assignCADPath(map, 'intake_motor', 'Team/Motor'), 'intake_motor', 'Team/Controller'), 'intake_motor', 'Team/Motor');
    const resolved = resolveMapping(assigned, 'cad', new Map([['housing', 'Team/Motor/Housing'], ['controller', 'Team/Controller'], ['sensor', 'Team/Encoder']]));
    expect(resolved.components.get('intake_motor')).toEqual(['housing', 'controller']);
    expect(assigned.components[0]?.cad_paths).toHaveLength(2);
    expect(assigned.components[0]?.placeholder_paths).toEqual(['Demo/Motor']);
    expect(assigned.components[1]).toEqual(map.components[1]);
    expect(map.components[0]?.cad_paths).toEqual([]);
  });
  it('scopes saved preferences to a model URL and named hierarchy independently of traversal order', () => {
    const key = mappingStorageKey('/models/robot/a.gltf', ['Root/B', 'Root/A']);
    expect(mappingStorageKey('/models/robot/a.gltf', ['Root/A', 'Root/B'])).toBe(key);
    expect(mappingStorageKey('/models/robot/a.gltf', ['Root/A', 'Root/C'])).not.toBe(key);
    expect(mappingStorageKey('/models/robot/b.gltf', ['Root/A', 'Root/B'])).not.toBe(key);
  });
  it('accepts a saved mapping and ignores corrupt or incompatible browser data', () => {
    expect(readMappingPreference(JSON.stringify(map))).toEqual(map);
    expect(readMappingPreference(null)).toBeNull();
    expect(readMappingPreference('{broken')).toBeNull();
    expect(readMappingPreference('{"version": 99}')).toBeNull();
  });
  it('keeps one robot\'s orientation and assignments from applying to another team\'s hierarchy', () => {
    const assigned = { ...assignCADPath(map, 'intake_motor', 'Robot/Motor'), cad_hierarchy_key: 'first-robot',
      model_rotation_degrees: [-90, 0, 0] satisfies [number, number, number] };
    const different = scopeComponentMap(assigned, 'other-robot');
    expect(different.model_rotation_degrees).toEqual([0, 0, 0]);
    expect(different.components[0]?.cad_paths).toEqual([]);
    expect(different.components[0]?.placeholder_paths).toEqual(['Demo/Motor']);
    expect(scopeComponentMap(assigned, 'first-robot')).toEqual(assigned);
    expect(scopeComponentMap(map, 'other-robot')).toEqual(map);
  });
});
