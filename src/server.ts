import { McpServer } from '@modelcontextprotocol/server';
import { SkillsExtension, type SkillSource } from '@modelcontextprotocol/server/ext/skills';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { loadLibraryConfig } from './config.ts';
import { Library, recordForUri, type SkillRecord } from './library.ts';
import { routerRecord } from './router.ts';
import { search } from './search.ts';
import { Listing } from './tiers.ts';

const MIME: Record<string, string> = { '.md': 'text/markdown', '.sh': 'text/x-shellscript', '.py': 'text/x-python', '.json': 'application/json' };
const mimeFor = (file: string) => MIME[file.slice(file.lastIndexOf('.'))] ?? 'text/plain';

export type ServerOptions = { library: string; project: string; version: string };

/** One skills catalog for one project, shared by every connection of this process. */
export class SkillwellService {
  readonly library: Library;
  readonly listing: Listing;
  readonly #servers = new Set<McpServer>();

  constructor(opts: Pick<ServerOptions, 'library' | 'project'>) {
    this.library = new Library(opts.library);
    this.listing = new Listing(opts.library, opts.project);
  }

  async all(): Promise<SkillRecord[]> {
    return this.library.scan(await loadLibraryConfig(this.library.root));
  }

  /** The router plus every skill this project lists right now. */
  async listed(): Promise<SkillRecord[]> {
    const all = await this.all();
    const ids = await this.listing.listedIds();
    const listed = all.filter((s) => ids.has(s.id));
    return [await routerRecord(all.length - listed.length), ...listed];
  }

  /** Every skill the server answers for, listed or not, router included. */
  async served(): Promise<SkillRecord[]> {
    const all = await this.all();
    return [await routerRecord(all.length), ...all];
  }

  source(): SkillSource {
    return {
      list: async () => ({ skills: (await this.listed()).map((s) => s.entry) }),
      get: async (uri) => {
        // The router's description counts unlisted skills, so serve the listed copy of it.
        const listed = await this.listed();
        return (listed.find((s) => s.entry.uri === uri) ?? (await this.served()).find((s) => s.entry.uri === uri))?.entry;
      },
      read: async (uri) => {
        const listed = await this.listed();
        const hit = recordForUri(listed, uri) ?? recordForUri(await this.served(), uri);
        const bytes = hit?.record.files[hit.file];
        if (!hit || !bytes) return undefined;
        if (hit.file === 'SKILL.md' && hit.record.pack) await this.listing.touch(hit.record.id);
        return { text: new TextDecoder().decode(bytes), mimeType: mimeFor(hit.file) };
      },
    };
  }

  async findSkill(query: string, limit = 8) {
    const hits = search(await this.all(), query, limit);
    const fresh = await this.listing.promote(hits.map((h) => h.id));
    if (fresh.length > 0) for (const s of this.#servers) s.sendResourceListChanged();
    return hits.map((s) => ({
      id: s.id,
      skill: `skillwell:${s.name}`,
      description: s.description,
      uri: s.entry.uri,
      dir: s.dir,
    }));
  }

  build(version: string): McpServer {
    const mcp = new McpServer({ name: 'skillwell', version });
    new SkillsExtension({ source: this.source() }).attach(mcp);
    mcp.registerTool(
      'find_skill',
      {
        description:
          'Search the skillwell library for skills that are not listed yet. Matches become listed skills (skillwell:<name>) to load with the Skill tool. Returns each match with its folder on disk.',
        inputSchema: z.object({
          query: z.string().describe('A few keywords describing the task'),
          limit: z.number().int().positive().max(25).optional(),
        }),
      },
      async ({ query, limit }) => {
        const hits = await this.findSkill(query, limit);
        const text =
          hits.length === 0
            ? 'No skill matches. Do the task without one.'
            : `${JSON.stringify(hits, null, 2)}\nThese are now listed as skillwell:<name>. Load the best match with the Skill tool.`;
        return { content: [{ type: 'text', text }] };
      },
    );
    this.#servers.add(mcp);
    return mcp;
  }
}

export function serve(opts: ServerOptions): void {
  const service = new SkillwellService(opts);
  serveStdio(() => service.build(opts.version), { onerror: (e) => console.error(`skillwell: ${e.message}`) });
}
