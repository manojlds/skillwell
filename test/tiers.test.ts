import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadLearned, loadLibraryConfig, loadProjectConfig, saveLearned, saveLibraryConfig, saveProjectConfig, DEFAULT_LIBRARY_CONFIG } from '../src/config.ts';
import { Listing, topLearned } from '../src/tiers.ts';
import { tempDir } from './helpers.ts';

async function setup(promotion: 'session' | 'remember', learnedCap = 20) {
  const lib = await tempDir();
  const project = await tempDir();
  await saveLibraryConfig(lib, { ...DEFAULT_LIBRARY_CONFIG, promotion, learnedCap });
  let t = 0;
  const listing = new Listing(lib, project, () => new Date(Date.UTC(2026, 0, 1, 0, 0, t++)));
  return { lib, project, listing };
}

test('session promotion lists found skills and writes nothing', async () => {
  const { project, listing } = await setup('session');
  assert.deepEqual(await listing.promote(['tools/pdf']), ['tools/pdf']);
  assert.ok((await listing.listedIds()).has('tools/pdf'));
  assert.deepEqual(await loadLearned(project), []);
  assert.deepEqual(await listing.promote(['tools/pdf']), [], 'already listed');
});

test('remember promotion writes learned.yaml, and a new session lists it', async () => {
  const { lib, project, listing } = await setup('remember');
  await listing.promote(['tools/pdf']);
  assert.deepEqual((await loadLearned(project)).map((e) => e.id), ['tools/pdf']);
  const next = new Listing(lib, project);
  assert.ok((await next.listedIds()).has('tools/pdf'));
});

test('a project setting overrides the library default', async () => {
  const { project, listing } = await setup('session');
  await saveProjectConfig(project, { promotion: 'remember', pinned: [] });
  await listing.promote(['tools/pdf']);
  assert.equal((await loadLearned(project)).length, 1);
});

test('pinned skills are always listed', async () => {
  const { project, listing } = await setup('session');
  await saveProjectConfig(project, { pinned: ['own/alpha'] });
  assert.deepEqual([...(await listing.listedIds())], ['own/alpha']);
});

test('the cap keeps the most recently used learned skills', async () => {
  const { lib, project, listing } = await setup('remember', 2);
  await listing.promote(['a/one']);
  await listing.promote(['a/two']);
  await listing.promote(['a/three']);
  const fresh = new Listing(lib, project);
  assert.deepEqual([...(await fresh.listedIds())].sort(), ['a/three', 'a/two']);
  await listing.touch('a/one');
  assert.deepEqual([...(await new Listing(lib, project).listedIds())].sort(), ['a/one', 'a/three']);
});

test('touch ignores skills that are not learned', async () => {
  const { project, listing } = await setup('remember');
  await listing.touch('a/one');
  assert.deepEqual(await loadLearned(project), []);
});

test('topLearned sorts by last use', () => {
  const out = topLearned(
    [
      { id: 'x', lastUsed: '2026-01-01T00:00:00Z' },
      { id: 'y', lastUsed: '2026-02-01T00:00:00Z' },
    ],
    1,
  );
  assert.deepEqual(out.map((e) => e.id), ['y']);
});

test('saveLearned round-trips', async () => {
  const project = await tempDir();
  await saveLearned(project, [{ id: 'a/b', lastUsed: '2026-01-01T00:00:00.000Z' }]);
  assert.deepEqual(await loadLearned(project), [{ id: 'a/b', lastUsed: '2026-01-01T00:00:00.000Z' }]);
});

test("a project's profiles list their skills like pins; unknown profiles are ignored", async () => {
  const { lib, project, listing } = await setup('session');
  const config = await loadLibraryConfig(lib);
  await saveLibraryConfig(lib, { ...config, profiles: { docs: ['tools/pdf', 'own/alpha'] } });
  await saveProjectConfig(project, { pinned: ['own/beta', 'own/alpha'], profiles: ['docs', 'gone'] });
  assert.deepEqual([...(await listing.listedIds())].sort(), ['own/alpha', 'own/beta', 'tools/pdf']);
  assert.deepEqual((await loadProjectConfig(project)).profiles, ['docs', 'gone'], 'round-trips');
});
