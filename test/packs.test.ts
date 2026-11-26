import assert from 'node:assert/strict';
import { readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { loadLibraryConfig, loadLock } from '../src/config.ts';
import { classify, defaultPackName, installPack, modifiedPacks, removePack, treeHash } from '../src/packs.ts';
import { gitRepoWithSkills, skillMd, tempDir, writeTree } from './helpers.ts';

test('classify: owner/repo, URLs and paths', () => {
  assert.deepEqual(classify('anthropics/skills-not-a-local-dir'), { fetch: 'git', url: 'https://github.com/anthropics/skills-not-a-local-dir.git' });
  assert.equal(classify('git@github.com:a/b.git').fetch, 'git');
  assert.equal(classify('https://example.com/x.git').fetch, 'git');
  assert.equal(classify('./my-skills').fetch, 'local');
  assert.equal(classify('test').fetch, 'local', 'an existing folder wins over shorthand');
  assert.equal(defaultPackName('https://github.com/Acme/Agent_Skills.git'), 'agent-skills');
});

test('classify: the source forms npx skills accepts', () => {
  const gh = 'https://github.com/anthropics/skills.git';
  assert.deepEqual(classify('anthropics/skills/skills/pdf'), { fetch: 'git', url: gh, path: 'skills/pdf' });
  assert.deepEqual(classify('anthropics/skills@pdf'), { fetch: 'git', url: gh, skills: ['pdf'] });
  assert.deepEqual(classify('https://github.com/anthropics/skills'), { fetch: 'git', url: gh });
  assert.deepEqual(classify('https://github.com/anthropics/skills/tree/main/skills/pdf'), {
    fetch: 'git',
    url: gh,
    ref: 'main',
    path: 'skills/pdf',
  });
  assert.deepEqual(classify('https://github.com/anthropics/skills/blob/v1/skills/pdf/SKILL.md'), {
    fetch: 'git',
    url: gh,
    ref: 'v1',
    path: 'skills/pdf',
  });
  assert.deepEqual(classify('https://skills.sh/anthropics/skills/pdf'), { fetch: 'git', url: gh, skills: ['pdf'] });
  assert.equal(defaultPackName('https://skills.sh/anthropics/skills/pdf'), 'skills');
  assert.equal(defaultPackName('anthropics/skills/skills/pdf'), 'skills');
});

test('add with a skill filter keeps only the named skills, by folder or frontmatter name', async () => {
  const src = await writeTree(await tempDir(), {
    'skills/pdf/SKILL.md': skillMd('pdf', 'PDFs.'),
    'skills/word-docs/SKILL.md': skillMd('docx', 'Word.'),
    'skills/slides/SKILL.md': skillMd('slides', 'Decks.'),
  });
  const lib = await tempDir();
  const res = await installPack(lib, { name: 'some', source: src, fetch: 'local', skills: ['pdf', 'docx'] });
  assert.deepEqual(res.skills, ['pdf', 'word-docs']);
  assert.deepEqual((await loadLibraryConfig(lib)).packs[0]?.skills, ['pdf', 'docx'], 'the filter is kept for update');
  await assert.rejects(installPack(lib, { name: 'some', source: src, fetch: 'local', skills: ['nope'] }), /not found.*nope/);
});

test('add a local folder: copies every skill, records config and lock', async () => {
  const src = await writeTree(await tempDir(), {
    'skills/pdf/SKILL.md': skillMd('pdf', 'PDFs.'),
    'skills/pdf/forms.md': 'forms',
    'other/docx/SKILL.md': skillMd('docx', 'Word.'),
    'README.md': 'not a skill',
  });
  const lib = await tempDir();
  const res = await installPack(lib, { name: 'mine', source: src, fetch: 'local' });
  assert.deepEqual(res.skills, ['docx', 'pdf']);
  assert.deepEqual((await readdir(path.join(lib, 'packs/mine'))).sort(), ['docx', 'pdf']);
  assert.equal((await loadLibraryConfig(lib)).packs[0]?.name, 'mine');
  assert.equal((await loadLock(lib)).packs.mine?.treeHash, await treeHash(path.join(lib, 'packs/mine')));
  assert.deepEqual(await modifiedPacks(lib), []);
});

test('a hand edit shows as modified, and update restores it', async () => {
  const src = await writeTree(await tempDir(), { 'pdf/SKILL.md': skillMd('pdf', 'PDFs.') });
  const lib = await tempDir();
  const pack = { name: 'mine', source: src, fetch: 'local' as const };
  await installPack(lib, pack);
  await writeFile(path.join(lib, 'packs/mine/pdf/SKILL.md'), 'edited');
  assert.deepEqual(await modifiedPacks(lib), ['mine']);
  await installPack(lib, pack);
  assert.deepEqual(await modifiedPacks(lib), []);
});

test('add from git records the commit and honours --path', async () => {
  const repo = await gitRepoWithSkills({
    'skills/haiku/SKILL.md': skillMd('haiku', 'Haiku.'),
    'examples/demo/SKILL.md': skillMd('demo', 'Demo.'),
  });
  const lib = await tempDir();
  const res = await installPack(lib, { name: 'poems', source: `file://${repo}`, fetch: 'git', path: 'skills' });
  assert.deepEqual(res.skills, ['haiku']);
  assert.match(res.commit ?? '', /^[0-9a-f]{40}$/);
  assert.equal((await loadLock(lib)).packs.poems?.commit, res.commit);
});

test('reserved and invalid pack names are refused, and a source without skills fails', async () => {
  const src = await writeTree(await tempDir(), { 'pdf/SKILL.md': skillMd('pdf', 'PDFs.') });
  const lib = await tempDir();
  await assert.rejects(installPack(lib, { name: 'own', source: src, fetch: 'local' }), /reserved/);
  await assert.rejects(installPack(lib, { name: 'Bad Name', source: src, fetch: 'local' }), /lowercase/);
  const empty = await writeTree(await tempDir(), { 'README.md': 'x' });
  await assert.rejects(installPack(lib, { name: 'empty', source: empty, fetch: 'local' }), /no SKILL.md/);
});

test('remove drops the folder, config and lock entry', async () => {
  const src = await writeTree(await tempDir(), { 'pdf/SKILL.md': skillMd('pdf', 'PDFs.') });
  const lib = await tempDir();
  await installPack(lib, { name: 'mine', source: src, fetch: 'local' });
  await removePack(lib, 'mine');
  assert.deepEqual((await loadLibraryConfig(lib)).packs, []);
  assert.deepEqual((await loadLock(lib)).packs, {});
  assert.deepEqual(await readdir(path.join(lib, 'packs')), []);
});
