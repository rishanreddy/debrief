import { describe, expect, it } from 'vitest';
import { IntakeError, sortIntake, sortCadIntake, walkEntries, type EntryLike, type IncomingFile } from '../src/lib/intake';

function item(path: string, size = 8): IncomingFile {
  const name = path.split('/').at(-1) ?? path;
  return { file: new File([new Uint8Array(size)], name), path };
}

function problem(items: IncomingFile[]): string {
  try { sortIntake(items); } catch (error) { if (error instanceof IntakeError) return error.message; throw error; }
  throw new Error('Expected the selection to be rejected.');
}

describe('sorting what a person drops', () => {
  it('accepts a Driver Station event file on its own or with a model, and sets its telemetry file aside', () => {
    const selected = sortIntake([item('Match.dsevents'), item('Robot.glb'), item('Match.dslog')]);
    expect(selected.log).toMatchObject({ kind: 'driver_station', entry: { path: 'Match.dsevents' } });
    expect(selected.cad).toHaveLength(1);
    expect(sortIntake([item('Match.DSEVENTS')]).log).toMatchObject({ kind: 'driver_station', entry: { path: 'Match.DSEVENTS' } });
    expect(sortIntake([item('Match.wpilog'), item('Match.dslog')]).log).toMatchObject({ kind: 'wpilog' });
  });

  it('refuses a telemetry file that has no event file or WPILOG beside it', () => {
    expect(problem([item('Match.dslog')])).toContain('.dsevents file only');
    expect(problem([item('Match.DSLOG'), item('Robot.glb')])).toContain('.dsevents file only');
  });

  it('refuses several logs and empty files before upload', () => {
    expect(problem([item('a.dsevents'), item('b.dsevents')])).toContain('one robot log at a time');
    expect(problem([item('a.wpilog'), item('a.dsevents')])).toContain('one robot log at a time');
    expect(problem([item('a.dsevents', 0)])).toContain('empty');
  });

  it('finds the log and the CAD in one mixed drop, in any order', () => {
    const result = sortIntake([item('Robot/buffers.bin'), item('match.wpilog'), item('Robot/Robot.gltf'), item('Robot/paint.png')]);
    expect(result.log).toMatchObject({ kind: 'wpilog', entry: { path: 'match.wpilog' } });
    expect(result.cad.map(entry => entry.path)).toEqual(['Robot/Robot.gltf', 'Robot/buffers.bin', 'Robot/paint.png']);
  });

  it('accepts a log alone, a model alone, and a binary GLB', () => {
    expect(sortIntake([item('match.WPILOG')])).toMatchObject({ log: { kind: 'wpilog', entry: { path: 'match.WPILOG' } }, cad: [] });
    expect(sortIntake([item('Robot.glb')])).toMatchObject({ log: null, cad: [{ path: 'Robot.glb' }] });
  });

  it('ignores operating-system leftovers and unrelated files instead of failing the drop', () => {
    const result = sortIntake([item('Robot/.DS_Store'), item('Robot/Thumbs.db'), item('__MACOSX/Robot/._Robot.gltf'), item('Robot/Robot.gltf'), item('Robot/notes.txt')]);
    expect(result.cad.map(entry => entry.path)).toEqual(['Robot/Robot.gltf']);
  });

  it('explains what to choose instead of guessing', () => {
    expect(problem([item('notes.txt')])).toContain('.dsevents or .wpilog');
    expect(problem([item('a.wpilog'), item('b.wpilog')])).toContain('one robot log at a time');
    expect(problem([item('a.glb'), item('b.gltf')])).toContain('one robot export');
    expect(problem([item('buffers.bin')])).toContain('.gltf or .glb file together');
  });

  it('applies the upload limits before anything is sent', () => {
    expect(problem([{ file: new File([], 'empty.wpilog'), path: 'empty.wpilog' }])).toContain('empty');
    const huge = { file: new File([], 'huge.wpilog'), path: 'huge.wpilog' };
    Object.defineProperty(huge.file, 'size', { value: 100 * 1024 * 1024 + 1 });
    expect(problem([huge])).toBe('Choose a log smaller than 100 MB.');
    const largeModel = item('Robot.glb');
    Object.defineProperty(largeModel.file, 'size', { value: 512 * 1024 * 1024 + 1 });
    expect(problem([largeModel])).toContain('under 1 GB');
  });
});

function file(path: string): EntryLike {
  const name = path.split('/').at(-1) ?? path;
  return { isFile: true, isDirectory: false, name, fullPath: `/${path}`, file: success => success(new File(['x'], name)) };
}

function folder(name: string, children: EntryLike[], batch = 2): EntryLike {
  return { isFile: false, isDirectory: true, name, fullPath: `/${name}`, createReader: () => {
    let offset = 0;
    return { readEntries: success => { const next = children.slice(offset, offset + batch); offset += batch; success(next); } };
  } };
}

describe('dropping a whole export folder', () => {
  it('reads every batch of a folder and keeps paths relative to the drop', async () => {
    const dropped = folder('Robot', [file('Robot/Robot.gltf'), file('Robot/a.bin'), file('Robot/b.bin'), folder('Robot/textures', [file('Robot/textures/paint.png')])]);
    const result = await walkEntries([dropped, file('match.wpilog')]);
    expect(result.map(entry => entry.path)).toEqual(['Robot/Robot.gltf', 'Robot/a.bin', 'Robot/b.bin', 'Robot/textures/paint.png', 'match.wpilog']);
    expect(sortIntake(result)).toMatchObject({ log: { kind: 'wpilog', entry: { path: 'match.wpilog' } } });
  });

  it('stops at a folder that is too large to be a robot export', async () => {
    const files = Array.from({ length: 5001 }, (_, index) => file(`Robot/part-${index}.bin`));
    await expect(walkEntries([folder('Robot', files, 100)])).rejects.toThrow('too many files');
  });
});

it('keeps setup CAD-only without changing mixed uploads in the workspace', () => {
  const cad = [item('Robot.gltf'), item('geometry.bin')];
  expect(sortCadIntake(cad).map(entry => entry.path)).toEqual(['Robot.gltf', 'geometry.bin']);
  for (const name of ['match.wpilog', 'match.dslog', 'match.dsevents']) {
    expect(() => sortCadIntake([item(name), ...cad])).toThrow('Open your logs after setup');
  }
  expect(() => sortCadIntake([item('notes.txt')])).toThrow('robot’s .glb');
  expect(() => sortCadIntake([item('geometry.bin')])).toThrow('robot’s .glb');
  expect(sortIntake([item('match.wpilog'), ...cad]).log?.kind).toBe('wpilog');
});
