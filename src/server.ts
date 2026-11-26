import { McpServer } from '@modelcontextprotocol/server';
import { SkillsExtension, type SkillSource } from '@modelcontextprotocol/server/ext/skills';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { loadLibraryConfig } from './config.ts';
import { Library, recordForUri, type SkillRecord } from './library.ts';
import { routerRecord } from './router.ts';
import { promotable, rank } from './search.ts';
import { Listing } from './tiers.ts';

const MIME: Record<string, string> = { '.md': 'text/markdown', '.sh': 'text/x-shellscript', '.py': 'text/x-python', '.json': 'application/json' };
const mimeFor = (file: string) => MIME[file.slice(file.lastIndexOf('.'))] ?? 'text/plain';

export const SERVER_INSTRUCTIONS = `skillwell serves the user's skill library. Only a few skills are listed up front.
Before starting a task that a skill might cover (a file format, a tool, a workflow, a house style), call find_skill with a few keywords.
If your client lists MCP skills, load a match as skillwell:<name> with the Skill tool. Otherwise call get_skill and follow the text it returns.`;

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

  /** By id (`pack/name`), `skillwell:name`, or a bare name (first match). */
  async resolve(ref: string): Promise<SkillRecord | undefined> {
    const all = await this.all();
    const key = ref.replace(/^skillwell:/, '');
    return all.find((s) => s.id === key) ?? all.find((s) => s.name === key);
  }

  async findSkill(query: string, limit = 5) {
    const hits = rank(await this.all(), query, limit);
    const { promoteTop } = await loadLibraryConfig(this.library.root);
    const listed = new Set(promotable(hits, promoteTop).map((h) => h.record.id));
    await this.promote([...listed]);
    return hits.map(({ record: s }) => ({
      id: s.id,
      skill: `skillwell:${s.name}`,
      description: s.description,
      dir: s.dir,
      listed: listed.has(s.id),
    }));
  }

  async promote(ids: string[]): Promise<void> {
    const fresh = await this.listing.promote(ids);
    if (fresh.length > 0) for (const s of this.#servers) s.sendResourceListChanged();
  }

  build(version: string): McpServer {
    const mcp = new McpServer({ name: 'skillwell', version }, { instructions: SERVER_INSTRUCTIONS });
    new SkillsExtension({ source: this.source() }).attach(mcp);
    mcp.registerTool(
      'find_skill',
      {
        description:
          "Search the user's skill library before a task a skill might cover. Returns matches with their folder on disk. Matches become listed MCP skills (skillwell:<name>); if your client has no MCP skills, load one with get_skill.",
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
            : `${JSON.stringify(hits, null, 2)}\nMatches with "listed": true are now MCP skills: load the best with the Skill tool as skillwell:<name>. Load any other match (or any match, if your client has no MCP skills) with get_skill.`;
        return { content: [{ type: 'text', text }] };
      },
    );
    mcp.registerTool(
      'get_skill',
      {
        description:
          'Load a skill from the library by name (as find_skill returned it) and return its instructions. For clients without MCP skills; follow the returned text. Bundled files are in the folder it names.',
        inputSchema: z.object({ skill: z.string().describe('pack/name, skillwell:name or name') }),
      },
      async ({ skill }) => {
        const record = await this.resolve(skill);
        if (!record) return { content: [{ type: 'text', text: `No skill "${skill}". Call find_skill first.` }], isError: true };
        await this.promote([record.id]);
        const files = Object.keys(record.files).filter((f) => f !== 'SKILL.md').sort();
        const header = [
          `skill: ${record.id}`,
          `folder: ${record.dir}`,
          files.length ? `files (relative to the folder): ${files.join(', ')}` : 'files: none besides SKILL.md',
          '',
        ].join('\n');
        return { content: [{ type: 'text', text: header + new TextDecoder().decode(record.files['SKILL.md']) }] };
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
