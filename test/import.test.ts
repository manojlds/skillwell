import assert from 'node:assert/strict';
import { lstat, mkdir, readdir, readlink, symlink } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { planImport, runImport, undoImport } from '../src/import.ts';
import { skillMd, tempDir, writeTree } from './helpers.ts';

/** ~/.claude/skills with a link into ~/.agents/skills, a plain skill and the app's synced folder. */
async function home() {
  const root = await tempDir('skillwell-home-');
  await writeTree(root, {
    '.agents/skills/browser/SKILL.md': skillMd('browser', 'Browse.'),
    '.agents/skills/typesafe/SKILL.md': skillMd('typesafe', 'Types.'),
    '.claude/skills/probe/SKILL.md': skillMd('probe', 'Probe.'),
    '.claude/skills/synced/abc/SKILL.md': skillMd('abc', 'App managed.'),
    '.claude/skills/notes/README.md': 'not a skill',
  });
  await symlink('../../.agents/skills/browser', path.join(root, '.claude/skills/browser'));
  return { root, dirs: [path.join(root, '.claude/skills'), path.join(root, '.agents/skills')] };
}

test('plan: follows links, imports each real skill once, skips synced and non-skills', async () => {
  const { dirs } = await home();
  const lib = await tempDir();
  const plan = await planImport(lib, dirs);
  assert.deepEqual(
    plan.items.map((i) => `${i.name}:${i.status}`),
    ['browser:import', 'probe:import', 'browser:duplicate', 'typesafe:import'],
  );
  assert.deepEqual(plan.skipped.map((s) => path.basename(s.entry)).sort(), ['notes', 'synced']);
});

test('a skill already in the library is reported, not overwritten or moved', async () => {
  const { root, dirs } = await home();
  const lib = await writeTree(await tempDir(), { 'skills/probe/SKILL.md': skillMd('probe', 'Mine.') });
  const plan = await planImport(lib, dirs);
  assert.equal(plan.items.find((i) => i.name === 'probe')?.status, 'exists');
  await runImport(lib, plan, { move: true });
  assert.ok(await lstat(path.join(root, '.claude/skills/probe')), 'left in place');
});

test('copy only: the library gets the skills and the originals stay', async () => {
  const { root, dirs } = await home();
  const lib = await tempDir();
  const res = await runImport(lib, await planImport(lib, dirs), { move: false });
  assert.deepEqual(res.imported, ['browser', 'probe', 'typesafe']);
  assert.equal(res.backup, undefined);
  assert.deepEqual((await readdir(path.join(lib, 'skills'))).sort(), ['browser', 'probe', 'typesafe']);
  assert.ok((await lstat(path.join(lib, 'skills/browser'))).isDirectory(), 'link resolved to a real folder');
  assert.ok(await lstat(path.join(root, '.claude/skills/browser')));
});

test('--move empties the native folders except synced, and undo puts everything back', async () => {
  const { root, dirs } = await home();
  const lib = await tempDir();
  const res = await runImport(lib, await planImport(lib, dirs), { move: true, now: new Date(0) });
  assert.deepEqual((await readdir(path.join(root, '.claude/skills'))).sort(), ['notes', 'synced']);
  assert.deepEqual(await readdir(path.join(root, '.agents/skills')), []);
  await undoImport(res.backup!);
  assert.deepEqual((await readdir(path.join(root, '.claude/skills'))).sort(), ['browser', 'notes', 'probe', 'synced']);
  assert.equal(await readlink(path.join(root, '.claude/skills/browser')), '../../.agents/skills/browser');
  assert.deepEqual((await readdir(path.join(root, '.agents/skills'))).sort(), ['browser', 'typesafe']);
});

test('undo refuses to overwrite something created since', async () => {
  const { root, dirs } = await home();
  const lib = await tempDir();
  const res = await runImport(lib, await planImport(lib, dirs), { move: true });
  await mkdir(path.join(root, '.agents/skills/typesafe'));
  await assert.rejects(undoImport(res.backup!), /exists again/);
});
