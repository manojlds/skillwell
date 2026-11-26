import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { skillEntry, type Skill } from '@modelcontextprotocol/server/ext/skills';

export type SkillRecord = {
  name: string;
  description: string;
  listed: boolean;
  entry: Skill;
  files: Record<string, Uint8Array>;
};

const BASE_URI = 'skill://';

export type LibraryOptions = {
  root: string;
  /** Skill names served by skills/get but left out of skills/list. */
  hidden: ReadonlySet<string>;
  /** Extra generated, listed skills, to measure listing cost in context. */
  dummies: number;
};

async function walk(dir: string, prefix = ''): Promise<Record<string, Uint8Array>> {
  const out: Record<string, Uint8Array> = {};
  for (const ent of await readdir(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) Object.assign(out, await walk(abs, rel));
    else if (ent.isFile()) out[rel] = new Uint8Array(await readFile(abs));
  }
  return out;
}

function frontmatterField(skill: Skill, key: string): string {
  const value = (skill.frontmatter as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : '';
}

async function record(name: string, files: Record<string, Uint8Array>, listed: boolean): Promise<SkillRecord> {
  const entry = await skillEntry(name, files, { baseUri: BASE_URI });
  return { name, description: frontmatterField(entry, 'description'), listed, entry, files };
}

function dummyFiles(i: number): Record<string, Uint8Array> {
  const name = `dummy-${String(i).padStart(3, '0')}`;
  const text = `---\nname: ${name}\ndescription: Use when the user asks about placeholder topic number ${i}, a synthetic skill that exists only to measure how much context a listed skill costs.\n---\n\n# ${name}\n\nReply with \`${name}-ok\`.\n`;
  return { 'SKILL.md': new TextEncoder().encode(text) };
}

/** Reads the library from disk on every call, so edits show up as new digests. */
export async function loadLibrary(opts: LibraryOptions): Promise<SkillRecord[]> {
  const out: SkillRecord[] = [];
  for (const ent of await readdir(opts.root, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const files = await walk(path.join(opts.root, ent.name));
    if (!files['SKILL.md']) continue;
    out.push(await record(ent.name, files, !opts.hidden.has(ent.name)));
  }
  for (let i = 1; i <= opts.dummies; i++) {
    const files = dummyFiles(i);
    out.push(await record(`dummy-${String(i).padStart(3, '0')}`, files, true));
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Splits `skill://<name>/<file>` into its parts. */
export function parseUri(uri: string): { name: string; file: string } | undefined {
  if (!uri.startsWith(BASE_URI)) return undefined;
  const rest = uri.slice(BASE_URI.length);
  const slash = rest.indexOf('/');
  if (slash <= 0) return undefined;
  return { name: rest.slice(0, slash), file: decodeURIComponent(rest.slice(slash + 1)) };
}

/** Lexical score: name hits beat description hits beat body hits. */
export function search(skills: SkillRecord[], query: string, limit = 8): SkillRecord[] {
  const terms = query.toLowerCase().split(/\W+/).filter(Boolean);
  const decoder = new TextDecoder();
  const scored = skills.map((s) => {
    const name = s.name.toLowerCase();
    const desc = s.description.toLowerCase();
    const body = decoder.decode(s.files['SKILL.md']).toLowerCase();
    let score = 0;
    for (const t of terms) {
      if (name.includes(t)) score += 10;
      if (desc.includes(t)) score += 3;
      if (body.includes(t)) score += 1;
    }
    return { s, score };
  });
  return scored
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.s);
}
