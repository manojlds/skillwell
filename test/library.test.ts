import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { Library, normalizeSkillMd, recordForUri } from '../src/library.ts';
import { promotable, rank, search, stem } from '../src/search.ts';
import type { SkillRecord } from '../src/library.ts';
import { sampleLibrary } from './helpers.ts';

test('scan reads own skills as pack "own" and packs by folder', async () => {
  const lib = await sampleLibrary();
  const skills = await new Library(lib).scan({ disabled: [] });
  assert.deepEqual(
    skills.map((s) => s.id),
    ['own/alpha', 'own/beta', 'tools/haiku', 'tools/pdf'],
  );
  assert.equal(skills.find((s) => s.id === 'tools/pdf')?.entry.uri, 'skill://tools/pdf/SKILL.md');
});

test('scan skips disabled packs and skills', async () => {
  const lib = await sampleLibrary();
  const skills = await new Library(lib).scan({ disabled: ['tools', 'own/beta'] });
  assert.deepEqual(skills.map((s) => s.id), ['own/alpha']);
});

test('${CLAUDE_SKILL_DIR} is replaced with the folder on disk, and the digest covers the served text', async () => {
  const lib = await sampleLibrary();
  const beta = (await new Library(lib).scan({ disabled: [] })).find((s) => s.id === 'own/beta')!;
  const md = new TextDecoder().decode(beta.files['SKILL.md']);
  assert.ok(md.includes(`${path.join(lib, 'skills', 'beta')}/scripts/hello.sh`), md);
  assert.ok(!md.includes('${CLAUDE_SKILL_DIR}'));
  const resources = beta.entry.resources as { uri: string; size: number }[];
  const entry = resources.find((r) => r.uri.endsWith('/SKILL.md'))!;
  assert.equal(entry.size, beta.files['SKILL.md']!.byteLength);
});

test('a rescan picks up an edited skill', async () => {
  const lib = await sampleLibrary();
  const library = new Library(lib);
  const first = (await library.scan({ disabled: [] })).find((s) => s.id === 'own/alpha')!;
  await new Promise((r) => setTimeout(r, 20));
  await writeFile(path.join(lib, 'skills/alpha/SKILL.md'), '---\nname: alpha\ndescription: Changed.\n---\n\nnew\n');
  const second = (await library.scan({ disabled: [] })).find((s) => s.id === 'own/alpha')!;
  assert.equal(second.description, 'Changed.');
  assert.notDeepEqual(first.entry.resources, second.entry.resources);
});

test('recordForUri finds the skill and the file inside it', async () => {
  const skills = await new Library(await sampleLibrary()).scan({ disabled: [] });
  const hit = recordForUri(skills, 'skill://own/beta/scripts/hello.sh');
  assert.equal(hit?.record.id, 'own/beta');
  assert.equal(hit?.file, 'scripts/hello.sh');
  assert.equal(recordForUri(skills, 'skill://own/nope/SKILL.md'), undefined);
});

test('search ranks name over description and ignores one-letter terms', async () => {
  const skills = await new Library(await sampleLibrary()).scan({ disabled: [] });
  assert.equal(search(skills, 'pirate haiku')[0]?.id, 'tools/haiku');
  assert.equal(search(skills, 'merge pdf')[0]?.id, 'tools/pdf');
  assert.deepEqual(search(skills, 'a'), []);
});

test('a skill whose name differs from its folder, or whose description is too long, is served fixed', async () => {
  const lib = await sampleLibrary();
  const long = 'x'.repeat(1500);
  await writeFile(path.join(lib, 'skills/alpha/SKILL.md'), `---\nname: alpha-skill\ndescription: ${long}\n---\n\nbody\n`);
  const library = new Library(lib);
  const alpha = (await library.scan({ disabled: [] })).find((s) => s.id === 'own/alpha')!;
  assert.equal(alpha.entry.frontmatter.name, 'alpha');
  assert.equal(alpha.description.length, 1024);
  assert.ok(new TextDecoder().decode(alpha.files['SKILL.md']).endsWith('\nbody\n'));
  assert.deepEqual(
    library.warnings.map((w) => w.id),
    ['own/alpha', 'own/alpha'],
  );
});

test('normalizeSkillMd leaves a valid SKILL.md byte for byte', () => {
  const bytes = new TextEncoder().encode('---\nname: a\ndescription: ok\n---\nbody');
  assert.equal(normalizeSkillMd(bytes, 'a').bytes, bytes);
});

test('rank stems, skips stopwords, and ignores what a description disclaims', () => {
  const rec = (name: string, description: string) =>
    ({ id: `p/${name}`, name, description, files: {} }) as unknown as SkillRecord;
  const skills = [
    rec('pdf', 'Merge, split and fill PDF files.'),
    rec('docx', 'Create Word documents. Do NOT use for PDFs.'),
    rec('notes', 'Take meeting notes.'),
  ];
  assert.deepEqual(rank(skills, 'merging pdfs').map((h) => h.record.id), ['p/pdf']);
  assert.deepEqual(rank(skills, 'the with for'), []);
  assert.equal(stem('merging'), stem('merges'));
  assert.equal(stem('files'), stem('file'));
});

test('promotable keeps at most `top` hits scoring at least two-thirds of the best', () => {
  const r = (id: string) => ({ id }) as never;
  const hits = [
    { record: r('a'), score: 30 },
    { record: r('b'), score: 20 },
    { record: r('c'), score: 19 },
  ];
  assert.deepEqual(promotable(hits, 1).map((h) => h.score), [30]);
  assert.deepEqual(promotable(hits, 5).map((h) => h.score), [30, 20]);
  assert.deepEqual(promotable(hits, 0), []);
  assert.equal(rank([], 'x').length, 0);
});
