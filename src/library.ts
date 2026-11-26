import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { skillEntry, type Skill } from '@modelcontextprotocol/server/ext/skills';
import { parse, stringify } from 'yaml';
import type { LibraryConfig } from './config.ts';
import { OWN_DIR, OWN_PACK, PACKS_DIR } from './paths.ts';

export const BASE_URI = 'skill://';

export type SkillRecord = {
  /** `pack/name`, e.g. `own/pdf` or `anthropic/docx`. */
  id: string;
  pack: string;
  name: string;
  description: string;
  /** Absolute folder on disk; empty for skills that live only in memory. */
  dir: string;
  /** Files as served (text files have `${CLAUDE_SKILL_DIR}` filled in). */
  files: Record<string, Uint8Array>;
  entry: Skill;
};

const TEXT_EXT = new Set(['.md', '.txt', '.markdown']);
const SKILL_DIR_VAR = '${CLAUDE_SKILL_DIR}';

/** MCP hosts do not set `${CLAUDE_SKILL_DIR}`; a local server knows the folder, so it fills it in. */
function substitute(rel: string, bytes: Uint8Array, dir: string): Uint8Array {
  if (!dir || !TEXT_EXT.has(path.extname(rel).toLowerCase())) return bytes;
  const text = new TextDecoder().decode(bytes);
  if (!text.includes(SKILL_DIR_VAR)) return bytes;
  return new TextEncoder().encode(text.replaceAll(SKILL_DIR_VAR, dir));
}

const MAX_DESCRIPTION = 1024;
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/;

/**
 * The skills spec requires `name` to equal the folder and `description` to fit 1024
 * characters; many published skills break one of them. Serve a fixed copy and say what changed.
 */
export function normalizeSkillMd(bytes: Uint8Array, folder: string): { bytes: Uint8Array; notes: string[] } {
  const text = new TextDecoder().decode(bytes);
  const m = FRONTMATTER.exec(text);
  if (!m) return { bytes, notes: [] };
  let fm: Record<string, unknown>;
  try {
    fm = (parse(m[1]!) ?? {}) as Record<string, unknown>;
  } catch {
    return { bytes, notes: [] };
  }
  const notes: string[] = [];
  if (fm.name !== folder) {
    notes.push(`frontmatter name "${String(fm.name)}" served as "${folder}" to match its folder`);
    fm.name = folder;
  }
  if (typeof fm.description === 'string' && fm.description.length > MAX_DESCRIPTION) {
    notes.push(`description cut from ${fm.description.length} to ${MAX_DESCRIPTION} characters`);
    fm.description = `${fm.description.slice(0, MAX_DESCRIPTION - 1)}…`;
  }
  if (notes.length === 0) return { bytes, notes };
  const fixed = `---\n${stringify(fm, { lineWidth: 0 }).trimEnd()}\n---\n${text.slice(m[0].length)}`;
  return { bytes: new TextEncoder().encode(fixed), notes };
}

type Stamp = { rel: string; abs: string; size: number; mtimeMs: number };

async function walk(dir: string, prefix = ''): Promise<Stamp[]> {
  const out: Stamp[] = [];
  for (const ent of await readdir(dir, { withFileTypes: true })) {
    if (ent.name === '.git' || ent.name === 'node_modules' || ent.name === '.venv') continue;
    const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...(await walk(abs, rel)));
    else if (ent.isFile()) {
      const s = await stat(abs);
      out.push({ rel, abs, size: s.size, mtimeMs: s.mtimeMs });
    }
  }
  return out;
}

const signature = (stamps: Stamp[]): string =>
  stamps
    .map((s) => `${s.rel}:${s.size}:${s.mtimeMs}`)
    .sort()
    .join('|');

export function frontmatterString(skill: Skill, key: string): string {
  const value = (skill.frontmatter as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : '';
}

/** Builds a record from files in memory (the router skill, tests). */
export async function memoryRecord(pack: string, name: string, files: Record<string, Uint8Array>): Promise<SkillRecord> {
  const skillPath = pack ? `${pack}/${name}` : name;
  const entry = await skillEntry(skillPath, files, { baseUri: BASE_URI });
  return { id: skillPath, pack, name, description: frontmatterString(entry, 'description'), dir: '', files, entry };
}

/** `note`: served with a fix. `error`: not served. */
export type Warning = { id: string; message: string; kind: 'note' | 'error' };

/**
 * Reads skills from `<root>/skills` (pack `own`) and `<root>/packs/<pack>`. A skill folder
 * is rebuilt only when a file's size or mtime changed, so repeated scans are cheap.
 */
export class Library {
  readonly root: string;
  #cache = new Map<string, { sig: string; record: SkillRecord; notes: string[] }>();
  warnings: Warning[] = [];

  constructor(root: string) {
    this.root = root;
  }

  async scan(config: Pick<LibraryConfig, 'disabled'>): Promise<SkillRecord[]> {
    const disabled = new Set(config.disabled);
    const warnings: Warning[] = [];
    const out: SkillRecord[] = [];
    const sources: { pack: string; dir: string }[] = [{ pack: OWN_PACK, dir: path.join(this.root, OWN_DIR) }];
    for (const pack of await subdirs(path.join(this.root, PACKS_DIR))) {
      sources.push({ pack, dir: path.join(this.root, PACKS_DIR, pack) });
    }
    const seen = new Set<string>();
    for (const { pack, dir } of sources) {
      if (disabled.has(pack)) continue;
      for (const name of await subdirs(dir)) {
        const id = `${pack}/${name}`;
        if (disabled.has(id)) continue;
        const skillDir = path.join(dir, name);
        try {
          const loaded = await this.#load(pack, name, skillDir);
          if (!loaded) continue;
          const { record, notes } = loaded;
          for (const message of notes) warnings.push({ id, message, kind: 'note' });
          if (seen.has(record.name)) warnings.push({ id, message: `another pack also has a skill named "${record.name}"`, kind: 'note' });
          seen.add(record.name);
          out.push(record);
        } catch (e) {
          warnings.push({ id, message: (e as Error).message, kind: 'error' });
        }
      }
    }
    this.warnings = warnings;
    return out.sort((a, b) => a.id.localeCompare(b.id));
  }

  async #load(pack: string, name: string, dir: string): Promise<{ record: SkillRecord; notes: string[] } | undefined> {
    const stamps = await walk(dir);
    if (!stamps.some((s) => s.rel === 'SKILL.md')) return undefined;
    const sig = signature(stamps);
    const cached = this.#cache.get(dir);
    if (cached && cached.sig === sig) return { record: cached.record, notes: cached.notes };
    const files: Record<string, Uint8Array> = {};
    for (const s of stamps) files[s.rel] = substitute(s.rel, new Uint8Array(await readFile(s.abs)), dir);
    const normalized = normalizeSkillMd(files['SKILL.md']!, name);
    files['SKILL.md'] = normalized.bytes;
    const entry = await skillEntry(`${pack}/${name}`, files, { baseUri: BASE_URI });
    const record: SkillRecord = {
      id: `${pack}/${name}`,
      pack,
      name,
      description: frontmatterString(entry, 'description'),
      dir,
      files,
      entry,
    };
    this.#cache.set(dir, { sig, record, notes: normalized.notes });
    return { record, notes: normalized.notes };
  }
}

async function subdirs(dir: string): Promise<string[]> {
  try {
    const ents = await readdir(dir, { withFileTypes: true });
    return ents.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name).sort();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
}

/** The record whose skill folder holds `uri` (its `SKILL.md` or a supporting file). */
export function recordForUri(records: readonly SkillRecord[], uri: string): { record: SkillRecord; file: string } | undefined {
  for (const record of records) {
    const base = record.entry.uri.slice(0, -'SKILL.md'.length);
    if (uri.startsWith(base)) return { record, file: decodeURIComponent(uri.slice(base.length)) };
  }
  return undefined;
}
