#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  effectiveSettings,
  loadLearned,
  loadLibraryConfig,
  loadLock,
  loadProjectConfig,
  pinnedIds,
  saveLearned,
  saveLibraryConfig,
  saveProjectConfig,
  type Promotion,
} from './config.ts';
import { defaultImportDirs, planImport, runImport, undoImport } from './import.ts';
import { Library } from './library.ts';
import { classify, defaultPackName, installPack, modifiedPacks, removePack } from './packs.ts';
import { libraryRoot, OWN_DIR, PACKS_DIR, projectRoot } from './paths.ts';
import { search } from './search.ts';
import { serve } from './server.ts';
import { sortLearned, topLearned } from './tiers.ts';

// package.json sits one level up from both src/cli.ts and dist/cli.js.
const VERSION = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;

const HELP = `skillwell ${VERSION}: one skill library, served over MCP

Library: $SKILLWELL_HOME or ~/.skillwell. Project: $SKILLWELL_PROJECT or the current folder.

  init                         create the library
  serve                        run the MCP server on stdio (what .mcp.json runs)
  add <source> [--as name] [--ref r] [--path sub] [--skill s]...
                               add a pack: a folder, a git URL, owner/repo[/path][@skill],
                               a github.com/…/tree/<ref>/<path> link, or a skills.sh link
  update [pack]                fetch packs again and update the lock
  remove <pack>                remove a pack
  import [dir...] [--move] [--dry-run]
                               copy skills from ~/.claude/skills and ~/.agents/skills (or dirs)
                               into the library; --move also takes them out of those folders
  import --undo <backup>       put moved skills back
  list [--pack p]              list skills
  find <query>                 search the library
  disable|enable <pack|pack/skill>
  pin|unpin <pack/skill>       always list a skill in this project
  profile                      list profiles (named sets of skills) and which this project uses
  profile set <name> <pack/skill>...      create or replace a profile
  profile add|rm <name> <pack/skill>...   change a profile's skills
  profile delete <name>        delete a profile
  profile use|drop <name>      list a profile's skills in this project, or stop
  learned                      skills this project remembers, and which are listed
  forget <pack/skill|--all>    drop remembered skills
  promotion <session|remember> [--global]
                               keep found skills for the session, or remember them per project
  doctor                       check packs against the lock and report problems
`;

type Ctx = { lib: string; project: string; args: string[]; flags: Record<string, string | string[] | boolean | undefined> };

async function knownIds(lib: string): Promise<Set<string>> {
  return new Set((await new Library(lib).scan({ disabled: [] })).map((s) => s.id));
}

async function requireSkillId(lib: string, id: string | undefined): Promise<string> {
  if (!id || !id.includes('/')) throw new Error('give a skill id: <pack>/<skill> (see `skillwell list`)');
  if (!(await knownIds(lib)).has(id)) throw new Error(`no skill "${id}" in the library`);
  return id;
}

const commands: Record<string, (c: Ctx) => Promise<void>> = {
  async init({ lib }) {
    await mkdir(path.join(lib, OWN_DIR), { recursive: true });
    await mkdir(path.join(lib, PACKS_DIR), { recursive: true });
    await saveLibraryConfig(lib, await loadLibraryConfig(lib));
    console.log(`library ready at ${lib}
Put your own skills in ${path.join(lib, OWN_DIR)}/<name>/SKILL.md.
Register the server with Claude Code:
  claude mcp add -s user skillwell -- skillwell serve`);
  },

  async serve({ lib, project }) {
    serve({ library: lib, project, version: VERSION });
  },

  async add({ lib, args, flags }) {
    const source = args[0];
    if (!source) throw new Error('usage: skillwell add <source> [--as name] [--ref r] [--path sub] [--skill s]...');
    const src = classify(source);
    const name = typeof flags.as === 'string' ? flags.as : defaultPackName(source);
    const skills = [...(src.skills ?? []), ...(Array.isArray(flags.skill) ? flags.skill : [])];
    const res = await installPack(lib, {
      name,
      source: src.url,
      fetch: src.fetch,
      ref: typeof flags.ref === 'string' ? flags.ref : src.ref,
      path: typeof flags.path === 'string' ? flags.path : src.path,
      ...(skills.length ? { skills: [...new Set(skills)] } : {}),
    });
    console.log(`added pack ${res.pack}${res.commit ? ` @ ${res.commit.slice(0, 12)}` : ''}: ${res.skills.length} skill${res.skills.length === 1 ? '' : 's'}`);
    for (const s of res.skills) console.log(`  ${res.pack}/${s}`);
  },

  async update({ lib, args }) {
    const config = await loadLibraryConfig(lib);
    const packs = args[0] ? config.packs.filter((p) => p.name === args[0]) : config.packs;
    if (args[0] && packs.length === 0) throw new Error(`no pack named "${args[0]}"`);
    const lock = await loadLock(lib);
    for (const pack of packs) {
      const before = lock.packs[pack.name];
      const res = await installPack(lib, pack);
      const changed = before?.treeHash !== res.treeHash;
      console.log(`${pack.name}: ${changed ? 'updated' : 'unchanged'}${res.commit ? ` @ ${res.commit.slice(0, 12)}` : ''}`);
    }
  },

  async import({ lib, args, flags }) {
    if (typeof flags.undo === 'string') {
      for (const p of await undoImport(path.resolve(flags.undo))) console.log(`restored ${p}`);
      return;
    }
    const dirs = args.length ? args.map((a) => path.resolve(a)) : defaultImportDirs();
    const plan = await planImport(lib, dirs);
    for (const s of plan.skipped) console.log(`skip     ${s.entry} (${s.reason})`);
    for (const i of plan.items) {
      const label = i.status === 'import' ? 'import  ' : i.status === 'exists' ? 'exists  ' : 'same as ';
      console.log(`${label} ${i.entry}${i.status === 'duplicate' ? ` (link to ${i.real})` : ''}${i.status === 'exists' ? ' (own/' + i.name + ' already in the library; left alone)' : ''}`);
    }
    if (flags['dry-run']) return;
    const res = await runImport(lib, plan, { move: Boolean(flags.move) });
    console.log(`imported ${res.imported.length} skill(s) as own/<name>`);
    if (res.backup) console.log(`originals moved to ${res.backup}\nundo: skillwell import --undo ${res.backup}`);
    else if (res.imported.length) console.log('originals left in place; agents still list them natively until you re-run with --move');
  },

  async remove({ lib, args }) {
    if (!args[0]) throw new Error('usage: skillwell remove <pack>');
    await removePack(lib, args[0]);
    console.log(`removed pack ${args[0]}`);
  },

  async list({ lib, project, flags }) {
    const config = await loadLibraryConfig(lib);
    const library = new Library(lib);
    const skills = await library.scan({ disabled: [] });
    const disabled = new Set(config.disabled);
    const proj = await loadProjectConfig(project);
    const pinned = new Set(proj.pinned);
    const inProfiles = (id: string) => (proj.profiles ?? []).filter((n) => config.profiles[n]?.includes(id)).map((n) => `profile ${n}`);
    for (const s of skills) {
      if (typeof flags.pack === 'string' && s.pack !== flags.pack) continue;
      const tags = [disabled.has(s.id) || disabled.has(s.pack) ? 'disabled' : '', pinned.has(s.id) ? 'pinned' : '', ...inProfiles(s.id)].filter(Boolean);
      console.log(`${s.id}${tags.length ? ` [${tags.join(', ')}]` : ''}\n    ${s.description}`);
    }
    for (const w of library.warnings) console.error(`warning: ${w.id}: ${w.message}`);
  },

  async find({ lib, args }) {
    const config = await loadLibraryConfig(lib);
    const hits = search(await new Library(lib).scan(config), args.join(' '));
    if (hits.length === 0) console.log('no matches');
    for (const s of hits) console.log(`${s.id}\n    ${s.description}`);
  },

  async disable({ lib, args }) {
    if (!args[0]) throw new Error('usage: skillwell disable <pack|pack/skill>');
    const config = await loadLibraryConfig(lib);
    if (!config.disabled.includes(args[0])) config.disabled.push(args[0]);
    await saveLibraryConfig(lib, config);
    console.log(`disabled ${args[0]}`);
  },

  async enable({ lib, args }) {
    if (!args[0]) throw new Error('usage: skillwell enable <pack|pack/skill>');
    const config = await loadLibraryConfig(lib);
    config.disabled = config.disabled.filter((d) => d !== args[0]);
    await saveLibraryConfig(lib, config);
    console.log(`enabled ${args[0]}`);
  },

  async pin({ lib, project, args }) {
    const id = await requireSkillId(lib, args[0]);
    const proj = await loadProjectConfig(project);
    if (!proj.pinned.includes(id)) proj.pinned.push(id);
    await saveProjectConfig(project, proj);
    console.log(`pinned ${id} in ${project}`);
  },

  async unpin({ project, args }) {
    const proj = await loadProjectConfig(project);
    proj.pinned = proj.pinned.filter((p) => p !== args[0]);
    await saveProjectConfig(project, proj);
    console.log(`unpinned ${args[0]}`);
  },

  async profile({ lib, project, args }) {
    const [action, name, ...ids] = args;
    const config = await loadLibraryConfig(lib);
    const proj = await loadProjectConfig(project);
    const active = new Set(proj.profiles ?? []);
    const needName = () => {
      if (!name) throw new Error(`usage: skillwell profile ${action} <name>${['set', 'add', 'rm'].includes(action!) ? ' <pack/skill>...' : ''}`);
      return name;
    };
    const needProfile = () => {
      const n = needName();
      if (!config.profiles[n]) throw new Error(`no profile "${n}" (see \`skillwell profile\`)`);
      return n;
    };
    const checkIds = async () => {
      if (ids.length === 0) throw new Error('give at least one skill id: <pack>/<skill>');
      for (const id of ids) await requireSkillId(lib, id);
    };
    switch (action) {
      case undefined:
      case 'list': {
        const names = Object.keys(config.profiles).sort();
        if (names.length === 0) console.log('no profiles yet: skillwell profile set <name> <pack/skill>...');
        for (const n of names) {
          console.log(`${n}${active.has(n) ? ' [in use here]' : ''}`);
          for (const id of config.profiles[n]!) console.log(`    ${id}`);
        }
        return;
      }
      case 'set': {
        const n = needName();
        if (!/^[a-z0-9][a-z0-9-]*$/.test(n)) throw new Error('profile names are lowercase letters, digits and dashes');
        await checkIds();
        config.profiles[n] = [...new Set(ids)];
        break;
      }
      case 'add': {
        const n = needProfile();
        await checkIds();
        config.profiles[n] = [...new Set([...config.profiles[n]!, ...ids])];
        break;
      }
      case 'rm': {
        const n = needProfile();
        config.profiles[n] = config.profiles[n]!.filter((id) => !ids.includes(id));
        break;
      }
      case 'delete': {
        delete config.profiles[needProfile()];
        await saveLibraryConfig(lib, config);
        return void console.log(`deleted profile ${name} (projects that use it now ignore it)`);
      }
      case 'use': {
        active.add(needProfile());
        proj.profiles = [...active].sort();
        await saveProjectConfig(project, proj);
        return void console.log(`using profile ${name} in ${project}: ${config.profiles[name!]!.length} skills listed`);
      }
      case 'drop': {
        if (!active.delete(needName())) throw new Error(`this project doesn't use profile "${name}"`);
        proj.profiles = [...active].sort();
        await saveProjectConfig(project, proj);
        return void console.log(`stopped using profile ${name} in ${project}`);
      }
      default:
        throw new Error(`unknown profile action "${action}": list, set, add, rm, delete, use or drop`);
    }
    await saveLibraryConfig(lib, config);
    console.log(`profile ${name}: ${config.profiles[name!]!.join(', ') || '(empty)'}`);
  },

  async learned({ lib, project }) {
    const settings = effectiveSettings(await loadLibraryConfig(lib), await loadProjectConfig(project));
    const learned = sortLearned(await loadLearned(project));
    const listed = new Set(topLearned(learned, settings.learnedCap).map((e) => e.id));
    console.log(`promotion: ${settings.promotion}, cap: ${settings.learnedCap}`);
    if (learned.length === 0) console.log('nothing learned yet');
    for (const e of learned) console.log(`${listed.has(e.id) ? 'listed     ' : 'search-only'}  ${e.id}  (last used ${e.lastUsed})`);
  },

  async forget({ project, args, flags }) {
    const learned = await loadLearned(project);
    const keep = flags.all ? [] : learned.filter((e) => e.id !== args[0]);
    if (!flags.all && keep.length === learned.length) throw new Error(`"${args[0]}" is not learned in this project`);
    await saveLearned(project, keep);
    console.log(flags.all ? 'forgot every learned skill' : `forgot ${args[0]}`);
  },

  async promotion({ lib, project, args, flags }) {
    const mode = args[0] as Promotion;
    if (mode !== 'session' && mode !== 'remember') throw new Error('usage: skillwell promotion <session|remember> [--global]');
    if (flags.global) {
      const config = await loadLibraryConfig(lib);
      config.promotion = mode;
      await saveLibraryConfig(lib, config);
      console.log(`library default promotion: ${mode}`);
    } else {
      const proj = await loadProjectConfig(project);
      proj.promotion = mode;
      await saveProjectConfig(project, proj);
      console.log(`promotion for ${project}: ${mode}`);
    }
  },

  async doctor({ lib, project }) {
    let problems = 0;
    const library = new Library(lib);
    const skills = await library.scan(await loadLibraryConfig(lib));
    for (const w of library.warnings) {
      if (w.kind === 'error') problems++;
      console.log(`${w.kind === 'error' ? 'skill' : 'note '} ${w.id}: ${w.message}${w.kind === 'error' ? ' (not served)' : ''}`);
    }
    for (const name of await modifiedPacks(lib)) {
      problems++;
      console.log(`pack ${name}: files differ from the lock (edited by hand?). Run \`skillwell update ${name}\` to restore.`);
    }
    const ids = new Set(skills.map((s) => s.id));
    const config = await loadLibraryConfig(lib);
    const proj = await loadProjectConfig(project);
    for (const n of proj.profiles ?? []) {
      if (!config.profiles[n]) {
        problems++;
        console.log(`profile ${n}: used by this project but not in the library`);
      }
    }
    for (const id of pinnedIds(config, proj)) {
      if (!ids.has(id)) {
        problems++;
        console.log(`pinned ${id}: not in the library (or disabled)`);
      }
    }
    console.log(problems === 0 ? `ok: ${skills.length} skills` : `${problems} problem(s)`);
    if (problems > 0) process.exitCode = 2;
  },
};

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      as: { type: 'string' },
      ref: { type: 'string' },
      path: { type: 'string' },
      skill: { type: 'string', multiple: true },
      pack: { type: 'string' },
      all: { type: 'boolean' },
      move: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      undo: { type: 'string' },
      global: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean' },
    },
  });
  if (values.version) return void console.log(VERSION);
  const [name, ...args] = positionals;
  const command = name ? commands[name] : undefined;
  if (!command || values.help) {
    console.log(HELP);
    if (name && !command) process.exitCode = 1;
    return;
  }
  await command({ lib: libraryRoot(), project: projectRoot(), args, flags: values });
}

main().catch((e: Error) => {
  console.error(`skillwell: ${e.message}`);
  process.exitCode = 1;
});
