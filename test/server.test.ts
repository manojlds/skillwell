import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { DEFAULT_LIBRARY_CONFIG, loadLearned, saveLibraryConfig, saveProjectConfig } from '../src/config.ts';
import { sampleLibrary, tempDir } from './helpers.ts';

const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/cli.ts');

async function connect(lib: string, project: string, onListChanged?: () => void) {
  const client = new Client(
    { name: 'skillwell-test', version: '0' },
    onListChanged ? { listChanged: { resources: { onChanged: () => onListChanged() } } } : {},
  );
  const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined));
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['--import', 'tsx', cli, 'serve'],
      env: { ...env, SKILLWELL_HOME: lib, SKILLWELL_PROJECT: project },
    }),
  );
  return { client, skills: new SkillsClient(client) };
}

const uris = async (skills: SkillsClient) => (await skills.list()).skills.map((s) => s.uri).sort();

test('lists the router and pinned skills only; answers for unlisted ones', async () => {
  const lib = await sampleLibrary();
  const project = await tempDir();
  await saveProjectConfig(project, { pinned: ['own/alpha'] });
  const { client, skills } = await connect(lib, project);
  try {
    assert.ok(skills.supported);
    assert.deepEqual(await uris(skills), ['skill://own/alpha/SKILL.md', 'skill://skillwell/SKILL.md']);
    const router = (await skills.list()).skills.find((s) => s.uri === 'skill://skillwell/SKILL.md')!;
    assert.match(String(router.frontmatter.description), /holds 3 more skills/);
    const { skill } = await skills.get('skill://tools/pdf/SKILL.md');
    const file = await skills.read(skill);
    assert.ok(file.verified);
  } finally {
    await client.close();
  }
});

test('find_skill promotes its hits, notifies, and returns the folder on disk', async () => {
  const lib = await sampleLibrary();
  const project = await tempDir();
  let changed = 0;
  const { client, skills } = await connect(lib, project, () => changed++);
  try {
    const res = await client.callTool({ name: 'find_skill', arguments: { query: 'pirate haiku' } });
    const text = (res.content as { type: string; text: string }[])[0]!.text;
    const hits = JSON.parse(text.slice(0, text.lastIndexOf(']') + 1)) as { id: string; dir: string; skill: string; listed: boolean }[];
    assert.equal(hits[0]?.id, 'tools/haiku');
    assert.equal(hits[0]?.skill, 'skillwell:haiku');
    assert.equal(hits[0]?.dir, path.join(lib, 'packs/tools/haiku'));
    assert.equal(hits[0]?.listed, true);
    assert.ok((await uris(skills)).includes('skill://tools/haiku/SKILL.md'));
    for (let i = 0; i < 50 && changed === 0; i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(changed > 0, 'resources/list_changed was sent');
    assert.deepEqual(await loadLearned(project), [], 'session mode writes nothing');
  } finally {
    await client.close();
  }
});

test('remember mode: a found skill is listed by the next server', async () => {
  const lib = await sampleLibrary();
  const project = await tempDir();
  await saveLibraryConfig(lib, { ...DEFAULT_LIBRARY_CONFIG, promotion: 'remember' });
  const first = await connect(lib, project);
  await first.client.callTool({ name: 'find_skill', arguments: { query: 'merge pdf' } });
  await first.client.close();
  assert.deepEqual((await loadLearned(project)).map((e) => e.id).includes('tools/pdf'), true);
  const second = await connect(lib, project);
  try {
    assert.ok((await uris(second.skills)).includes('skill://tools/pdf/SKILL.md'));
  } finally {
    await second.client.close();
  }
});

test('get_skill returns the instructions and folder, for clients without MCP skills', async () => {
  const lib = await sampleLibrary();
  const project = await tempDir();
  const { client, skills } = await connect(lib, project);
  try {
    const res = await client.callTool({ name: 'get_skill', arguments: { skill: 'skillwell:beta' } });
    const text = (res.content as { text: string }[])[0]!.text;
    assert.match(text, /^skill: own\/beta\nfolder: .*skills\/beta\nfiles \(relative to the folder\): scripts\/hello.sh\n/);
    assert.ok(text.includes(`${path.join(lib, 'skills/beta')}/scripts/hello.sh`));
    assert.ok((await uris(skills)).includes('skill://own/beta/SKILL.md'), 'get_skill also lists it');
    const missing = await client.callTool({ name: 'get_skill', arguments: { skill: 'nope' } });
    assert.equal(missing.isError, true);
  } finally {
    await client.close();
  }
});

test('the server sends instructions that point at find_skill', async () => {
  const { client } = await connect(await sampleLibrary(), await tempDir());
  try {
    assert.match(client.getInstructions() ?? '', /find_skill/);
  } finally {
    await client.close();
  }
});

test('find_skill lists only its best matches; weaker ones stay loadable with get_skill', async () => {
  const lib = await sampleLibrary();
  const project = await tempDir();
  const { client, skills } = await connect(lib, project);
  try {
    // "pdf" names one skill; "version" and "check" each touch a weaker one.
    const res = await client.callTool({ name: 'find_skill', arguments: { query: 'pdf version check' } });
    const text = (res.content as { text: string }[])[0]!.text;
    const hits = JSON.parse(text.slice(0, text.lastIndexOf(']') + 1)) as { id: string; listed: boolean }[];
    assert.ok(hits.length > 2, text);
    assert.deepEqual(hits.filter((h) => h.listed).map((h) => h.id), ['tools/pdf']);
    const listed = await uris(skills);
    assert.deepEqual(listed, ['skill://skillwell/SKILL.md', 'skill://tools/pdf/SKILL.md']);
  } finally {
    await client.close();
  }
});
