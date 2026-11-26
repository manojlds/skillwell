import type { SkillRecord } from './library.ts';

const BODY_BYTES = 8192;

export type Hit = { record: SkillRecord; score: number };

/** Lexical ranking: whole-term hits in the name beat the description, which beat the body. */
export function search(skills: readonly SkillRecord[], query: string, limit = 8): SkillRecord[] {
  return rank(skills, query, limit).map((h) => h.record);
}

/** The hits worth listing: at most `top`, each scoring at least half the best. */
export function promotable(hits: readonly Hit[], top: number): Hit[] {
  const best = hits[0]?.score ?? 0;
  return hits.slice(0, Math.max(0, top)).filter((h) => h.score * 2 >= best);
}

export function rank(skills: readonly SkillRecord[], query: string, limit = 8): Hit[] {
  const terms = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1);
  if (terms.length === 0) return [];
  const decoder = new TextDecoder();
  const scored = skills.map((s) => {
    const name = s.name.toLowerCase();
    const desc = s.description.toLowerCase();
    const md = s.files['SKILL.md'];
    const body = md ? decoder.decode(md.subarray(0, BODY_BYTES)).toLowerCase() : '';
    let score = 0;
    for (const t of terms) {
      if (name === t) score += 20;
      else if (name.includes(t)) score += 10;
      if (desc.includes(t)) score += 4;
      if (body.includes(t)) score += 1;
    }
    return { s, score };
  });
  return scored
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.s.id.localeCompare(b.s.id))
    .slice(0, limit)
    .map((x) => ({ record: x.s, score: x.score }));
}
