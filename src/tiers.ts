import { effectiveSettings, loadLearned, pinnedIds, loadLibraryConfig, loadProjectConfig, saveLearned, type LearnedEntry } from './config.ts';

/**
 * Which skills `skills/list` serves for one project, in three tiers plus this session:
 * pinned (always, including the project's profiles), learned (remembered, capped, least recently used drop out),
 * and skills found during this session.
 */
export class Listing {
  readonly library: string;
  readonly project: string;
  readonly session = new Set<string>();
  #now: () => Date;

  constructor(library: string, project: string, now: () => Date = () => new Date()) {
    this.library = library;
    this.project = project;
    this.#now = now;
  }

  async settings() {
    const [lib, proj] = await Promise.all([loadLibraryConfig(this.library), loadProjectConfig(this.project)]);
    return { ...effectiveSettings(lib, proj), pinned: pinnedIds(lib, proj) };
  }

  /** Ids listed up front, router excluded. */
  async listedIds(): Promise<Set<string>> {
    const { learnedCap, pinned } = await this.settings();
    const learned = topLearned(await loadLearned(this.project), learnedCap);
    return new Set([...pinned, ...learned.map((e) => e.id), ...this.session]);
  }

  /** Lists `ids` for the rest of the session and, under `remember`, for the project. Returns the newly listed ones. */
  async promote(ids: string[]): Promise<string[]> {
    const before = await this.listedIds();
    for (const id of ids) this.session.add(id);
    const { promotion } = await this.settings();
    if (promotion === 'remember') await this.#remember(ids);
    return ids.filter((id) => !before.has(id));
  }

  /** Marks a skill used, keeping a learned skill near the top. */
  async touch(id: string): Promise<void> {
    const learned = await loadLearned(this.project);
    if (!learned.some((e) => e.id === id)) return;
    await this.#remember([id]);
  }

  async #remember(ids: string[]): Promise<void> {
    const at = this.#now().toISOString();
    const byId = new Map((await loadLearned(this.project)).map((e) => [e.id, e]));
    for (const id of ids) byId.set(id, { id, lastUsed: at });
    await saveLearned(this.project, sortLearned([...byId.values()]));
  }
}

export function sortLearned(entries: LearnedEntry[]): LearnedEntry[] {
  return [...entries].sort((a, b) => b.lastUsed.localeCompare(a.lastUsed) || a.id.localeCompare(b.id));
}

/** The `cap` most recently used learned skills. */
export function topLearned(entries: LearnedEntry[], cap: number): LearnedEntry[] {
  return sortLearned(entries).slice(0, Math.max(0, cap));
}
