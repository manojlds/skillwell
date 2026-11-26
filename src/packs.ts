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

export type Source = { fetch: FetchKind; url: string; ref?: string; path?: string; skills?: string[] };

/**
 * Reads a pack source, in the forms `npx skills add` accepts:
 * - a folder that exists (always wins)
 * - `owner/repo`, `owner/repo/sub/path`, `owner/repo@skill` (GitHub)
 * - `https://github.com/owner/repo/tree/<ref>/<path>` (a folder on a branch or tag)
 * - `https://skills.sh/owner/repo/skill`
 * - any other git URL (`https://…`, `ssh://…`, `git@…`, `file://…`)
 * Anything else is taken as a (missing) local path.
 */
export function classify(source: string): Source {
  if (existsSync(source)) return { fetch: 'local', url: path.resolve(source) };
  const gh = (owner: string, repo: string) => `https://github.com/${owner}/${repo.replace(/\.git$/, '')}.git`;

  const short = /^([\w.-]+)\/([\w.-]+)((?:\/[\w.-]+)*)(?:@([\w.-]+))?$/.exec(source);
  if (short && !source.startsWith('.')) {
    const [, owner, repo, sub, skill] = short;
    return { fetch: 'git', url: gh(owner!, repo!), ...(sub ? { path: sub.slice(1) } : {}), ...(skill ? { skills: [skill] } : {}) };
  }
  const tree = /^https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(?:tree|blob)\/([^/]+)(?:\/(.+?))?\/?$/.exec(source);
  if (tree) {
    const [, owner, repo, ref, sub] = tree;
    const dir = sub?.replace(/\/SKILL\.md$/, '');
    return { fetch: 'git', url: gh(owner!, repo!), ref, ...(dir ? { path: dir } : {}) };
  }
  const repoUrl = /^https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)\/?$/.exec(source);
  if (repoUrl) return { fetch: 'git', url: gh(repoUrl[1]!, repoUrl[2]!) };
  const hub = /^https?:\/\/(?:www\.)?skills\.sh\/([\w.-]+)\/([\w.-]+)(?:\/([\w.-]+))?\/?$/.exec(source);
  if (hub) {
    const [, owner, repo, skill] = hub;
    return { fetch: 'git', url: gh(owner!, repo!), ...(skill ? { skills: [skill] } : {}) };
  }
  if (/^(https?|ssh|git|file):\/\//.test(source) || source.startsWith('git@')) return { fetch: 'git', url: source };
  return { fetch: 'local', url: path.resolve(source) };
}

/** A default pack name from the source: the repo or folder name. */
export function defaultPackName(source: string): string {
  const c = classify(source);
  const from = c.fetch === 'git' ? c.url : source;
  const base = from.replace(/\.git$/, '').replace(/\/+$/, '').split(/[/:]/).pop() ?? 'pack';
  return base.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'pack';
}

/** The `name:` in a SKILL.md's frontmatter, if it has one. */
async function frontmatterName(dir: string): Promise<string | undefined> {
  const text = await readFile(path.join(dir, 'SKILL.md'), 'utf8');
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
  return /^name:\s*["']?([^"'\r\n]+?)["']?\s*$/m.exec(fm)?.[1];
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
    let skillDirs = await findSkillDirs(fetched.dir);
    if (skillDirs.length === 0) throw new Error(`no SKILL.md found in ${pack.source}${pack.path ? `/${pack.path}` : ''}`);
    if (pack.skills?.length) {
      const wanted = new Set(pack.skills);
      const kept: string[] = [];
      for (const dir of skillDirs) {
        const names = [path.basename(dir), await frontmatterName(dir)].filter((n): n is string => !!n && wanted.has(n));
        if (names.length === 0) continue;
        kept.push(dir);
        for (const n of names) wanted.delete(n);
      }
      if (wanted.size) throw new Error(`not found in ${pack.source}: ${[...wanted].join(', ')}`);
      skillDirs = kept;
    }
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
