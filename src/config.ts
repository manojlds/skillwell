import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parse, stringify } from 'yaml';
import { LIBRARY_CONFIG, LIBRARY_LOCK, PROJECT_CONFIG, PROJECT_DIR, PROJECT_LEARNED } from './paths.ts';

export type Promotion = 'session' | 'remember';
export type FetchKind = 'local' | 'git';

export type PackConfig = {
  name: string;
  source: string;
  fetch: FetchKind;
  /** git only: branch or tag to follow. */
  ref?: string;
  /** Subfolder of the source to take skills from. */
  path?: string;
  /** Only these skills (folder or frontmatter name); all when absent. */
  skills?: string[];
};

export type LibraryConfig = {
  promotion: Promotion;
  /** Most remembered skills listed per project; least recently used drop to search-only. */
  learnedCap: number;
  /** How many of find_skill's best matches become listed skills. */
  promoteTop: number;
  packs: PackConfig[];
  /** Skill ids (`pack/skill`) or pack names never served. */
  disabled: string[];
  /** Named sets of skill ids that a project can switch on together. */
  profiles: Record<string, string[]>;
};

export type ProjectConfig = {
  promotion?: Promotion;
  learnedCap?: number;
  /** Skill ids always listed for this project. */
  pinned: string[];
  /** Library profiles in use here; their skills are listed as if pinned. */
  profiles?: string[];
};

export type LearnedEntry = { id: string; lastUsed: string };

export type LockEntry = { commit?: string; treeHash: string; fetchedAt: string };
export type LibraryLock = { packs: Record<string, LockEntry> };

export const DEFAULT_LIBRARY_CONFIG: LibraryConfig = {
  promotion: 'session',
  learnedCap: 20,
  promoteTop: 2,
  packs: [],
  disabled: [],
  profiles: {},
};

async function readText(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
}

/** Writes through a temp file and a rename, so a reader never sees half a file. */
export async function writeAtomic(file: string, text: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, text);
  await rename(tmp, file);
}

const isPromotion = (v: unknown): v is Promotion => v === 'session' || v === 'remember';
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);

export async function loadLibraryConfig(root: string): Promise<LibraryConfig> {
  const text = await readText(path.join(root, LIBRARY_CONFIG));
  const raw = (text ? parse(text) : {}) as Record<string, unknown> | null;
  const r = raw ?? {};
  const packs = Array.isArray(r.packs) ? (r.packs as PackConfig[]) : [];
  return {
    promotion: isPromotion(r.promotion) ? r.promotion : DEFAULT_LIBRARY_CONFIG.promotion,
    learnedCap: typeof r.learnedCap === 'number' ? r.learnedCap : DEFAULT_LIBRARY_CONFIG.learnedCap,
    promoteTop: typeof r.promoteTop === 'number' ? r.promoteTop : DEFAULT_LIBRARY_CONFIG.promoteTop,
    packs: packs.filter((p) => p && typeof p.name === 'string' && typeof p.source === 'string'),
    disabled: strings(r.disabled),
    profiles: profileMap(r.profiles),
  };
}

function profileMap(v: unknown): Record<string, string[]> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, ids]) => [k, strings(ids)]));
}

export async function saveLibraryConfig(root: string, config: LibraryConfig): Promise<void> {
  await writeAtomic(path.join(root, LIBRARY_CONFIG), stringify(config));
}

export async function loadLock(root: string): Promise<LibraryLock> {
  const text = await readText(path.join(root, LIBRARY_LOCK));
  return text ? (JSON.parse(text) as LibraryLock) : { packs: {} };
}

export async function saveLock(root: string, lock: LibraryLock): Promise<void> {
  const sorted = Object.fromEntries(Object.entries(lock.packs).sort(([a], [b]) => a.localeCompare(b)));
  await writeAtomic(path.join(root, LIBRARY_LOCK), `${JSON.stringify({ packs: sorted }, null, 2)}\n`);
}

export async function loadProjectConfig(project: string): Promise<ProjectConfig> {
  const text = await readText(path.join(project, PROJECT_DIR, PROJECT_CONFIG));
  const r = ((text ? parse(text) : {}) ?? {}) as Record<string, unknown>;
  return {
    promotion: isPromotion(r.promotion) ? r.promotion : undefined,
    learnedCap: typeof r.learnedCap === 'number' ? r.learnedCap : undefined,
    pinned: strings(r.pinned),
    ...(Array.isArray(r.profiles) ? { profiles: strings(r.profiles) } : {}),
  };
}

export async function saveProjectConfig(project: string, config: ProjectConfig): Promise<void> {
  const out: Record<string, unknown> = {};
  if (config.promotion) out.promotion = config.promotion;
  if (config.learnedCap !== undefined) out.learnedCap = config.learnedCap;
  out.pinned = config.pinned;
  if (config.profiles?.length) out.profiles = config.profiles;
  await writeAtomic(path.join(project, PROJECT_DIR, PROJECT_CONFIG), stringify(out));
}

export async function loadLearned(project: string): Promise<LearnedEntry[]> {
  const text = await readText(path.join(project, PROJECT_DIR, PROJECT_LEARNED));
  const r = ((text ? parse(text) : {}) ?? {}) as { learned?: unknown };
  if (!Array.isArray(r.learned)) return [];
  return (r.learned as LearnedEntry[]).filter((e) => e && typeof e.id === 'string' && typeof e.lastUsed === 'string');
}

export async function saveLearned(project: string, learned: LearnedEntry[]): Promise<void> {
  await writeAtomic(path.join(project, PROJECT_DIR, PROJECT_LEARNED), stringify({ learned }));
}

/** The project's setting wins over the library's. */
export function effectiveSettings(lib: LibraryConfig, project: ProjectConfig): { promotion: Promotion; learnedCap: number } {
  return {
    promotion: project.promotion ?? lib.promotion,
    learnedCap: project.learnedCap ?? lib.learnedCap,
  };
}

/** Pinned skills plus every skill in the project's profiles, in that order, without repeats. */
export function pinnedIds(lib: LibraryConfig, project: ProjectConfig): string[] {
  const fromProfiles = (project.profiles ?? []).flatMap((name) => lib.profiles[name] ?? []);
  return [...new Set([...project.pinned, ...fromProfiles])];
}
