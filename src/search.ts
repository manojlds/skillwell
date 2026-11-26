import type { SkillRecord } from './library.ts';

const BODY_BYTES = 8192;

/** BM25F: per-field weights, with length normalisation per field. */
const FIELDS = { name: 4, description: 2, body: 1 } as const;
const K1 = 1.2;
const B = 0.75;

type Field = keyof typeof FIELDS;

const STOPWORDS = new Set(
  (
    'a an and any are as at be by can do does for from has have how i if in into is it its me my of on or ' +
    'our should so than that the their them then there these this to use used uses using want was we what ' +
    'when whenever where which while who will with would you your skill skills user users'
  ).split(' '),
);

export type Hit = { record: SkillRecord; score: number };

/** Lowercase words of two or more letters, minus stopwords, crudely stemmed. */
export function terms(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t))
    .map(stem);
}

/** Folds common English suffixes so "merging", "merges" and "merge" meet. */
export function stem(t: string): string {
  if (t.length <= 3 || /\d/.test(t)) return t;
  let s = t;
  if (s.endsWith('ies') && s.length > 4) s = s.slice(0, -3) + 'y';
  else if (s.endsWith('sses')) s = s.slice(0, -2);
  else if (s.endsWith('s') && !s.endsWith('ss') && !s.endsWith('us')) s = s.slice(0, -1);
  if (s.endsWith('ing') && s.length > 5) s = s.slice(0, -3);
  else if (s.endsWith('ed') && s.length > 4) s = s.slice(0, -2);
  if (s.endsWith('e') && s.length > 3) s = s.slice(0, -1);
  return s;
}

/** Drops "Do NOT use for X" sentences, so a skill isn't found by what it disclaims. */
export function positive(text: string): string {
  return text
    .split(/(?<=[.!?])\s+/)
    .filter((s) => !/\b(do not|don't|never|not for|not meant for)\b/i.test(s))
    .join(' ');
}

type Doc = { record: SkillRecord; tf: Record<Field, Map<string, number>>; len: Record<Field, number> };

const cache = new WeakMap<SkillRecord, Doc>();
const decoder = new TextDecoder();

function doc(record: SkillRecord): Doc {
  let d = cache.get(record);
  if (d) return d;
  const md = record.files['SKILL.md'];
  const text: Record<Field, string> = {
    name: record.name,
    description: positive(record.description),
    body: md ? decoder.decode(md.subarray(0, BODY_BYTES)) : '',
  };
  const tf = {} as Doc['tf'];
  const len = {} as Doc['len'];
  for (const f of Object.keys(FIELDS) as Field[]) {
    const counts = new Map<string, number>();
    const ts = terms(text[f]);
    for (const t of ts) counts.set(t, (counts.get(t) ?? 0) + 1);
    tf[f] = counts;
    len[f] = ts.length;
  }
  d = { record, tf, len };
  cache.set(record, d);
  return d;
}

export function search(skills: readonly SkillRecord[], query: string, limit = 8): SkillRecord[] {
  return rank(skills, query, limit).map((h) => h.record);
}

/** The hits worth listing: at most `top`, each scoring at least two-thirds of the best. */
export function promotable(hits: readonly Hit[], top: number): Hit[] {
  const best = hits[0]?.score ?? 0;
  return hits.slice(0, Math.max(0, top)).filter((h) => h.score * 3 >= best * 2);
}

/** BM25F over name, description and the start of SKILL.md, plus a bonus for terms in the name. */
export function rank(skills: readonly SkillRecord[], query: string, limit = 8): Hit[] {
  const q = [...new Set(terms(query))];
  if (q.length === 0 || skills.length === 0) return [];
  const docs = skills.map(doc);
  const n = docs.length;
  const fields = Object.keys(FIELDS) as Field[];
  const avg = {} as Record<Field, number>;
  for (const f of fields) avg[f] = docs.reduce((sum, d) => sum + d.len[f], 0) / n || 1;

  const idf = new Map<string, number>();
  for (const t of q) {
    const df = docs.filter((d) => fields.some((f) => d.tf[f].has(t))).length;
    idf.set(t, Math.log(1 + (n - df + 0.5) / (df + 0.5)));
  }

  const scored = docs.map((d) => {
    let score = 0;
    for (const t of q) {
      let w = 0;
      for (const f of fields) {
        const tf = d.tf[f].get(t);
        if (tf) w += (FIELDS[f] * tf) / (1 - B + (B * d.len[f]) / avg[f]);
      }
      if (w > 0) score += idf.get(t)! * (w / (K1 + w));
      // A term naming the skill is the strongest signal there is; don't let saturation hide it.
      if (d.tf.name.has(t)) score += idf.get(t)!;
    }
    return { record: d.record, score };
  });
  return scored
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.record.id.localeCompare(b.record.id))
    .slice(0, limit);
}
