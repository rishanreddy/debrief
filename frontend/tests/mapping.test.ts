import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { indexHierarchy, pathMatches, resolveMapping } from '../src/aframe/mapping';
import { componentMapSchema } from '../src/types/viewer';

interface Node { name: string; children: Node[]; userData: Record<string, unknown> }
function node(name: string, children: Node[] = []): Node { return { name, children, userData: {} }; }
const map = componentMapSchema.parse(JSON.parse(readFileSync(new URL('../public/models/component-map.json', import.meta.url), 'utf8')));

describe('component paths', () => {
  it('uses original CAD names, encodes separators, and distinguishes repeated siblings', () => {
    const first = node('sanitized_name'); first.userData.cadName = 'Motor/cover';
    const second = node('Motor/cover');
    const root = node('Robot', [first, second, node('Unnamed node')]);
    const paths = indexHierarchy(root);
    expect(paths.get(first)).toBe('Robot/Motor%2Fcover[1]');
    expect(paths.get(second)).toBe('Robot/Motor%2Fcover[2]');
  });
  it('matches complete path segments instead of similarly named parts', () => {
    expect(pathMatches('Robot/Motor/Housing', 'Robot/Motor')).toBe(true);
    expect(pathMatches('Robot/MotorExtra', 'Robot/Motor')).toBe(false);
  });
  it('maps multiple meshes and supports overlapping assembly and motor components', () => {
    const housing = node('Housing'); const controller = node('Controller');
    const root = node('Demo robot', [node('Intake', [node('Intake motor', [housing]), node('Intake controller', [controller])])]);
    const resolved = resolveMapping(map, 'placeholder', indexHierarchy(root));
    expect(resolved.components.get('intake_motor')).toContain(housing);
    expect(resolved.components.get('intake_motor')).toContain(controller);
    expect(resolved.memberships.get(housing)).toEqual(['intake_motor', 'intake_assembly']);
    expect(resolved.components.get('drive_encoder')).toEqual([]);
  });
  it('rejects duplicate logical component identifiers', () => {
    expect(() => componentMapSchema.parse({ ...map, components: [...map.components, map.components[0]] })).toThrow();
  });
  it('leaves an unknown team CAD unmapped instead of guessing physical component roles', () => {
    const root = node('Another team robot', [node('Motor', [node('Housing')]), node('Sensor')]);
    const result = resolveMapping(map, 'cad', indexHierarchy(root));
    expect([...result.components.values()].every(matches => matches.length === 0)).toBe(true);
  });
});
