import type { ComponentMap, ModelKind } from '../types/viewer';

export interface HierarchyNode<T> {
  name: string;
  children: T[];
  userData: { [key: string]: unknown };
}

export function cadName<T>(node: HierarchyNode<T>): string {
  const original: unknown = node.userData.cadName ?? node.userData.name;
  return typeof original === 'string' && original.trim() ? original : node.name || 'Unnamed node';
}

/** The name a person reads. CAD exports wrap each part in an "occurrence of" group; paths keep it. */
export function partLabel(name: string): string {
  return name.replace(/^occurrence of\s+/i, '') || name;
}

// Paths encode slashes in part names. Duplicate sibling names get a local occurrence
// suffix, not a global mesh index. Renaming/reordering ambiguous CAD nodes needs remapping.
export function indexHierarchy<T extends HierarchyNode<T>>(root: T): Map<T, string> {
  const paths = new Map<T, string>();
  function visit(node: T, path: string): void {
    paths.set(node, path);
    const totals = new Map<string, number>();
    for (const child of node.children) {
      const name = cadName(child);
      totals.set(name, (totals.get(name) ?? 0) + 1);
    }
    const seen = new Map<string, number>();
    for (const child of node.children) {
      const name = cadName(child);
      const occurrence = (seen.get(name) ?? 0) + 1;
      seen.set(name, occurrence);
      const segment = `${encodeURIComponent(name)}${(totals.get(name) ?? 0) > 1 ? `[${occurrence}]` : ''}`;
      visit(child, `${path}/${segment}`);
    }
  }
  visit(root, encodeURIComponent(cadName(root)));
  return paths;
}

export function pathMatches(path: string, target: string): boolean {
  return path === target || path.startsWith(`${target}/`);
}

export function resolveMapping<T>(map: ComponentMap, kind: ModelKind, paths: Map<T, string>) {
  const components = new Map<string, T[]>();
  const memberships = new Map<T, string[]>();
  for (const component of map.components) {
    const targets = kind === 'cad' ? component.cad_paths : component.placeholder_paths;
    const matches: T[] = [];
    for (const [object, path] of paths) {
      if (targets.some(target => pathMatches(path, target))) {
        matches.push(object);
        memberships.set(object, [...(memberships.get(object) ?? []), component.id]);
      }
    }
    components.set(component.id, matches);
  }
  return { components, memberships };
}
