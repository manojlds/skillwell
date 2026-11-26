import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { loadLibraryConfig, loadLock, saveLibraryConfig, saveLock, type FetchKind, type PackConfig } from './config.ts';
import { OWN_PACK, PACKS_DIR, ROUTER_NAME } from './paths.ts';

const run = promisify(execFile);
const PACK_NAME = /^[a-z0-9][a-z0-9-]*$/;

/**
 * A folder that exists is local. Otherwise `owner/repo` is GitHub shorthand, anything with a
 * scheme or `git@` is a git URL, and the rest is a (missing) path.
 */
export function classify(source: string): { fetch: FetchKind; url: string } {
  if (existsSync(source)) return { fetch: 'local', url: path.resolve(source) };
  if (/^[\w.-]+\/[\w.-]+$/.test(source) && !source.startsWith('.')) {
    return { fetch: 'git', url: `https://github.com/${source}.git` };
  }
  if (/^(https?|ssh|git|file):\/\//.test(source) || source.startsWith('git@')) return { fetch: 'git', url: source };
  return { fetch: 'local', url: path.resolve(source) };
}

/** A default pack name from the source: the repo or folder name. */
export function defaultPackName(source: string): string {
  const base = source.replace(/\.git$/, '').replace(/\/+$/, '').split(/[/:]/).pop() ?? 'pack';
  return base.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'pack';
}

/** Folders under `dir` (to depth 4) that hold a SKILL.md, without descending into a skill. */
export async function findSkillDirs(dir: string, depth = 4): Promise<string[]> {
  const ents = await readdir(dir, { withFileTypes: true });
  if (ents.some((e) => e.isFile() && e.name === 'SKILL.md')) return [dir];
  if (depth === 0) return [];
  const out: string[] = [];
  for (const e of ents) {
    if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'node_modules') continue;
    out.push(...(await findSkillDirs(path.join(dir, e.name), depth - 1)));
  }
  return out;
}

/** sha256 over every file's path and content, in path order. Stable across machines. */
export async function treeHash(dir: string): Promise<string> {
  const files: string[] = [];
  const walk = async (d: string, prefix: string) => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(path.join(d, e.name), rel);
      else if (e.isFile()) files.push(rel);
    }
  };
  await walk(dir, '');
  const h = createHash('sha256');
  for (const rel of files.sort()) {
    h.update(`${rel}\0`);
    h.update(createHash('sha256').update(await readFile(path.join(dir, rel))).digest('hex'));
    h.update('\n');
  }
  return `sha256:${h.digest('hex')}`;
}

type Fetched = { dir: string; commit?: string; cleanup: () => Promise<void> };

async function fetchSource(pack: PackConfig): Promise<Fetched> {
  if (pack.fetch === 'local') {
    await stat(pack.source);
    return { dir: pack.path ? path.join(pack.source, pack.path) : pack.source, cleanup: async () => {} };
  }
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'skillwell-git-'));
  const cleanup = () => rm(tmp, { recursive: true, force: true });
  try {
    const args = ['clone', '--depth', '1', '--quiet'];
    if (pack.ref) args.push('--branch', pack.ref);
    await run('git', [...args, pack.source, tmp]);
    const { stdout } = await run('git', ['-C', tmp, 'rev-parse', 'HEAD']);
    return { dir: pack.path ? path.join(tmp, pack.path) : tmp, commit: stdout.trim(), cleanup };
  } catch (e) {
    await cleanup();
    throw e;
  }
}

export type AddResult = { pack: string; skills: string[]; commit?: string; treeHash: string };

/**
 * Copies every skill in the source into `packs/<name>/<skill>/`, staged in a temp folder
 * and swapped in whole, then records the pack in the config and the lock.
 */
export async function installPack(root: string, pack: PackConfig): Promise<AddResult> {
  if (!PACK_NAME.test(pack.name)) throw new Error(`pack name "${pack.name}" must be lowercase letters, digits and dashes`);
  if (pack.name === OWN_PACK || pack.name === ROUTER_NAME) throw new Error(`pack name "${pack.name}" is reserved`);
  const fetched = await fetchSource(pack);
  try {
    const skillDirs = await findSkillDirs(fetched.dir);
    if (skillDirs.length === 0) throw new Error(`no SKILL.md found in ${pack.source}${pack.path ? `/${pack.path}` : ''}`);
    const packsDir = path.join(root, PACKS_DIR);
    const stage = path.join(packsDir, `.stage-${pack.name}-${process.pid}`);
    await rm(stage, { recursive: true, force: true });
    const names: string[] = [];
    for (const dir of skillDirs) {
      const name = path.basename(dir);
      if (names.includes(name)) throw new Error(`two skills in ${pack.source} are both named "${name}"`);
      names.push(name);
      await cp(dir, path.join(stage, name), {
        recursive: true,
        filter: (src) => !/(^|[/\\])(\.git|node_modules)([/\\]|$)/.test(path.relative(dir, src)),
      });
    }
    const hash = await treeHash(stage);
    const target = path.join(packsDir, pack.name);
    const old = path.join(packsDir, `.old-${pack.name}-${process.pid}`);
    const hadOld = await exists(target);
    if (hadOld) await rename(target, old);
    await rename(stage, target);
    if (hadOld) await rm(old, { recursive: true, force: true });

    const config = await loadLibraryConfig(root);
    config.packs = [...config.packs.filter((p) => p.name !== pack.name), pack].sort((a, b) => a.name.localeCompare(b.name));
    await saveLibraryConfig(root, config);
    const lock = await loadLock(root);
    lock.packs[pack.name] = { commit: fetched.commit, treeHash: hash, fetchedAt: new Date().toISOString() };
    await saveLock(root, lock);
    return { pack: pack.name, skills: names.sort(), commit: fetched.commit, treeHash: hash };
  } finally {
    await fetched.cleanup();
  }
}

export async function removePack(root: string, name: string): Promise<void> {
  const config = await loadLibraryConfig(root);
  if (!config.packs.some((p) => p.name === name)) throw new Error(`no pack named "${name}"`);
  config.packs = config.packs.filter((p) => p.name !== name);
  await saveLibraryConfig(root, config);
  const lock = await loadLock(root);
  delete lock.packs[name];
  await saveLock(root, lock);
  await rm(path.join(root, PACKS_DIR, name), { recursive: true, force: true });
}

/** Packs whose files no longer match their lock entry. */
export async function modifiedPacks(root: string): Promise<string[]> {
  const lock = await loadLock(root);
  const out: string[] = [];
  for (const [name, entry] of Object.entries(lock.packs)) {
    const dir = path.join(root, PACKS_DIR, name);
    if (!(await exists(dir)) || (await treeHash(dir)) !== entry.treeHash) out.push(name);
  }
  return out;
}

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}
