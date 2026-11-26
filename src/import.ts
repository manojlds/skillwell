import { cp, lstat, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { OWN_DIR } from './paths.ts';

/** Folders agents read skills from natively. */
export function defaultImportDirs(): string[] {
  const home = os.homedir();
  return [path.join(home, '.claude', 'skills'), path.join(home, '.agents', 'skills')];
}

/** App-managed folders that are not the user's to move. */
const SKIP = new Set(['synced']);

export type ImportItem = {
  name: string;
  /** Where the agent finds it (may be a symlink). */
  entry: string;
  /** The real folder behind it. */
  real: string;
  status: 'import' | 'exists' | 'duplicate';
};

export type ImportPlan = { items: ImportItem[]; skipped: { entry: string; reason: string }[] };

async function isDir(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}

/** What `import` would do. A skill reached twice (a symlink and its target) is imported once. */
export async function planImport(library: string, dirs: string[]): Promise<ImportPlan> {
  const items: ImportItem[] = [];
  const skipped: ImportPlan['skipped'] = [];
  const seenReal = new Set<string>();
  const seenName = new Set<string>();
  for (const dir of dirs) {
    let ents: string[];
    try {
      ents = (await readdir(dir)).sort();
    } catch {
      continue;
    }
    for (const name of ents) {
      const entry = path.join(dir, name);
      if (name.startsWith('.') || SKIP.has(name)) {
        skipped.push({ entry, reason: 'managed by the app' });
        continue;
      }
      if (!(await isDir(entry))) continue;
      let real: string;
      try {
        real = await realpath(entry);
      } catch {
        skipped.push({ entry, reason: 'broken link' });
        continue;
      }
      try {
        await stat(path.join(real, 'SKILL.md'));
      } catch {
        skipped.push({ entry, reason: 'no SKILL.md' });
        continue;
      }
      let status: ImportItem['status'] = 'import';
      if (seenReal.has(real)) status = 'duplicate';
      else if (seenName.has(name)) {
        skipped.push({ entry, reason: `another skill named "${name}" was found first` });
        continue;
      } else if (await isDir(path.join(library, OWN_DIR, name))) status = 'exists';
      seenReal.add(real);
      seenName.add(name);
      items.push({ name, entry, real, status });
    }
  }
  return { items, skipped };
}

export type ImportResult = { imported: string[]; backup?: string };

/** Moves `from` to `to`, copying when they are on different filesystems. Symlinks move as links. */
async function move(from: string, to: string): Promise<void> {
  await mkdir(path.dirname(to), { recursive: true });
  try {
    await rename(from, to);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
    await cp(from, to, { recursive: true, verbatimSymlinks: true });
    await rm(from, { recursive: true, force: true });
  }
}

/**
 * Copies each planned skill into the library's own skills. With `move`, the originals
 * (links and folders) go to `<library>/.imported/<time>/`, with a `restore.json` that lists
 * where each came from, so the agent no longer lists them natively.
 */
export async function runImport(library: string, plan: ImportPlan, opts: { move: boolean; now?: Date }): Promise<ImportResult> {
  const imported: string[] = [];
  for (const item of plan.items) {
    if (item.status !== 'import') continue;
    await cp(item.real, path.join(library, OWN_DIR, item.name), { recursive: true, dereference: true });
    imported.push(item.name);
  }
  if (!opts.move) return { imported };

  const stamp = (opts.now ?? new Date()).toISOString().replace(/[:.]/g, '-');
  const backup = path.join(library, '.imported', stamp);
  const moved: { from: string; to: string }[] = [];
  // Move what was imported now, plus links to it. A skill already in the library stays put:
  // it may be a different skill that happens to share the name.
  const importedReal = new Set(plan.items.filter((i) => imported.includes(i.name) && i.status === 'import').map((i) => i.real));
  const entries = plan.items.filter((i) => importedReal.has(i.real));
  // Links first, so a link never moves after the folder it points at.
  const links: ImportItem[] = [];
  const folders: ImportItem[] = [];
  for (const item of entries) ((await lstat(item.entry)).isSymbolicLink() ? links : folders).push(item);
  for (const item of [...links, ...folders]) {
    const to = path.join(backup, `${moved.length}-${path.basename(path.dirname(path.dirname(item.entry)))}-${item.name}`);
    await move(item.entry, to);
    moved.push({ from: item.entry, to });
  }
  await writeFile(path.join(backup, 'restore.json'), `${JSON.stringify(moved, null, 2)}\n`);
  return { imported, backup };
}

/** Puts every moved original back where it was. */
export async function undoImport(backup: string): Promise<string[]> {
  const moved = JSON.parse(await readFile(path.join(backup, 'restore.json'), 'utf8')) as { from: string; to: string }[];
  const restored: string[] = [];
  for (const m of [...moved].reverse()) {
    try {
      await lstat(m.from);
      throw new Error(`${m.from} exists again; not overwriting it`);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    await move(m.to, m.from);
    restored.push(m.from);
  }
  return restored;
}
