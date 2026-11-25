import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { SkillsExtension, type SkillSource } from '@modelcontextprotocol/server/ext/skills';
import { z } from 'zod';
import { loadLibrary, parseUri, search, type LibraryOptions } from './library.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = process.env.SKILLWELL_ROOT ?? path.resolve(here, '../spike/skills');
const logFile = process.env.SKILLWELL_LOG ?? path.resolve(here, '../spike/requests.jsonl');

const options: LibraryOptions = {
  root,
  hidden: new Set((process.env.SKILLWELL_HIDDEN ?? 'gamma').split(',').filter(Boolean)),
  dummies: Number(process.env.SKILLWELL_DUMMIES ?? '0'),
};

function log(kind: string, data: unknown): void {
  appendFileSync(logFile, `${JSON.stringify({ t: new Date().toISOString(), kind, data })}\n`);
}

/** Unlisted skills that find_skill returned; listed from then on (SKILLWELL_PROMOTE=0 turns this off). */
const promoted = new Set<string>();
const promote = process.env.SKILLWELL_PROMOTE !== '0';

const mimeFor = (file: string): string =>
  file.endsWith('.md') ? 'text/markdown' : file.endsWith('.sh') ? 'text/x-shellscript' : 'text/plain';

const source: SkillSource = {
  async list() {
    const skills = await loadLibrary(options);
    return { skills: skills.filter((s) => s.listed || promoted.has(s.name)).map((s) => s.entry) };
  },
  async get(uri) {
    const name = parseUri(uri)?.name;
    return (await loadLibrary(options)).find((s) => s.name === name)?.entry;
  },
  async read(uri) {
    const parts = parseUri(uri);
    if (!parts) return undefined;
    const skill = (await loadLibrary(options)).find((s) => s.name === parts.name);
    const bytes = skill?.files[parts.file];
    if (!bytes) return undefined;
    return { text: new TextDecoder().decode(bytes), mimeType: mimeFor(parts.file) };
  },
};

const skills = new SkillsExtension({ source });

function build(era: string): McpServer {
  const mcp = new McpServer({ name: 'skillwell', version: '0.0.0' });
  skills.attach(mcp);
  mcp.registerTool(
    'find_skill',
    {
      description:
        'Search the skillwell library, including skills not listed up front. Returns name, description and the skill:// URI of each match. Load a match by its URI.',
      inputSchema: z.object({ query: z.string(), limit: z.number().int().positive().optional() }),
    },
    async ({ query, limit }) => {
      const hits = search(await loadLibrary(options), query, limit);
      const out = hits.map((s) => ({ name: s.name, description: s.description, uri: s.entry.uri, listed: s.listed }));
      log('tool/find_skill', { query, hits: out.map((h) => h.name) });
      const fresh = promote ? out.filter((h) => !h.listed && !promoted.has(h.name)).map((h) => h.name) : [];
      if (fresh.length > 0) {
        for (const name of fresh) promoted.add(name);
        mcp.sendResourceListChanged();
        log('promote', { names: fresh });
      }
      const note = promote
        ? '\nMatches are now listed as skillwell skills (skillwell:<name>). Load one with the Skill tool.'
        : '';
      return { content: [{ type: 'text', text: JSON.stringify(out, null, 2) + note }] };
    },
  );
  log('instance', { era });
  return mcp;
}

// Log every request the client sends, so the spike can see what the host actually calls.
let pending = '';
process.stdin.on('data', (chunk: Buffer) => {
  pending += chunk.toString('utf8');
  let nl: number;
  while ((nl = pending.indexOf('\n')) >= 0) {
    const line = pending.slice(0, nl);
    pending = pending.slice(nl + 1);
    try {
      const m = JSON.parse(line) as { method?: string; params?: unknown };
      if (m.method) log('rpc', { method: m.method, params: m.params });
    } catch {
      log('unparsed', line.slice(0, 200));
    }
  }
});

serveStdio(({ era }) => build(era), { onerror: (e) => log('error', String(e)) });
log('start', { root, hidden: [...options.hidden], dummies: options.dummies });
