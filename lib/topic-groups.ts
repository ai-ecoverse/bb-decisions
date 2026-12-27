// Puts documents that are about the same thing into groups, by their words alone: each
// word counts by how rare it is, the documents become short vectors (latent semantic
// analysis), and the closest ones are joined (average linkage). No model, no network,
// and the same documents always give the same groups.

/** Called between steps, so that a long run can let others work in between. */
export type Breathe = () => Promise<void>;
const LONGEST_BREATH_MS = 50;
/** Gives way to other work now and then, and ends the run when it's no longer wanted. */
export function breather(signal: AbortSignal): Breathe {
  let since = performance.now();
  return async () => {
    if (performance.now() - since < LONGEST_BREATH_MS) return;
    await new Promise((resolve) => setImmediate(resolve));
    signal.throwIfAborted();
    since = performance.now();
  };
}

type Row = Array<[term: number, weight: number]>;
type Vector = Float64Array<ArrayBuffer>;

/** Directions that the documents are reduced to. */
const DIRECTIONS = 100;
const ROUNDS = 3;

const dot = (one: Vector, other: Vector): number => {
  let sum = 0;
  for (let index = 0; index < one.length; index++) sum += one[index]! * other[index]!;
  return sum;
};
const scale = (vector: Vector): Vector => {
  const length = Math.sqrt(dot(vector, vector));
  return length < 1e-9 ? vector.fill(0) : vector.map((value) => value / length);
};

/** Weighs each document's words by how rare they are, and gives every document length one. */
function weigh(documents: ReadonlyArray<ReadonlyMap<string, number>>) {
  const counts = new Map<string, number>();
  for (const document of documents) {
    for (const word of document.keys()) counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  const terms = new Map<string, number>();
  for (const [word, count] of counts) {
    if (count > 1) terms.set(word, terms.size);
  }
  const rows = documents.map((document): Row => {
    const row = [...document].flatMap(([word, weight]): Row => {
      const term = terms.get(word);
      if (term === undefined) return [];
      return [[term, weight * Math.log(1 + documents.length / counts.get(word)!)]];
    });
    const length = Math.sqrt(row.reduce((sum, [, weight]) => sum + weight ** 2, 0));
    return row.map(([term, weight]) => [term, weight / length]);
  });
  return { rows, terms: terms.size };
}

/** Makes vectors that point the same way in part point in directions of their own. */
async function apart(vectors: Vector[], breathe: Breathe): Promise<Vector[]> {
  const done: Vector[] = [];
  for (const vector of vectors) {
    let next = vector;
    // Twice, since the first pass leaves a rounding error.
    for (let pass = 0; pass < 2; pass++) {
      for (const other of done) {
        const share = dot(next, other);
        for (let index = 0; index < next.length; index++) next[index]! -= share * other[index]!;
      }
      next = scale(next);
    }
    done.push(next);
    await breathe();
  }
  return done;
}

/**
 * The documents as vectors along the directions in which they differ most, so that two
 * meet that share few words but the same kind of words.
 */
async function shorten(rows: readonly Row[], terms: number, breathe: Breathe): Promise<Vector[]> {
  const toTerms = (byDocument: Vector): Vector => {
    const byTerm = new Float64Array(terms);
    for (const [index, row] of rows.entries()) {
      for (const [term, weight] of row) byTerm[term]! += weight * byDocument[index]!;
    }
    return byTerm;
  };
  const toDocuments = (byTerm: Vector): Vector =>
    Float64Array.from(rows, (row) =>
      row.reduce((sum, [term, weight]) => sum + weight * byTerm[term]!, 0),
    );
  // Any start will do; this one is the same each time.
  let seed = 3;
  const random = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647 - 0.5;
  const size = Math.min(DIRECTIONS, Math.floor(rows.length / 3));
  let directions = Array.from({ length: size }, () => Float64Array.from(rows, random));
  for (let round = 0; round < ROUNDS; round++) {
    directions = (await apart(directions, breathe)).map(toTerms).map(toDocuments);
  }
  const columns = (await apart((await apart(directions, breathe)).map(toTerms), breathe)).map(
    toDocuments,
  );
  return rows.map((_, index) => scale(Float64Array.from(columns, (column) => column[index]!)));
}

/** Joins the two groups that are most alike on average, until none are more than `cut`. */
async function join(vectors: readonly Vector[], cut: number, breathe: Breathe) {
  const alike: Float32Array[] = [];
  for (const one of vectors) {
    alike.push(Float32Array.from(vectors, (other) => dot(one, other)));
    await breathe();
  }
  const groups = new Map(vectors.map((_, index) => [index, [index]]));
  const closestTo = (group: number): number => {
    let closest = -1;
    for (const other of groups.keys()) {
      if (other === group) continue;
      if (closest === -1 || alike[group]![other]! > alike[group]![closest]!) closest = other;
    }
    return closest;
  };
  // Each group's closest other one, so that not every pair is compared at every step.
  const closest = vectors.map((_, index) => closestTo(index));
  const mostAlike = (): number | null => {
    let [best, found]: [number, number | null] = [cut, null];
    for (const group of groups.keys()) {
      const value = closest[group] === -1 ? cut : alike[group]![closest[group]!]!;
      if (value > best) [best, found] = [value, group];
    }
    return found;
  };
  const merge = (kept: number, gone: number) => {
    const [mine, theirs] = [groups.get(kept)!, groups.get(gone)!];
    groups.delete(gone);
    for (const other of groups.keys()) {
      const sum = alike[kept]![other]! * mine.length + alike[gone]![other]! * theirs.length;
      alike[kept]![other] = alike[other]![kept] = sum / (mine.length + theirs.length);
    }
    mine.push(...theirs);
    for (const other of groups.keys()) {
      const known = closest[other]!;
      if ([known, other].includes(kept) || known === gone) closest[other] = closestTo(other);
      else if (alike[other]![kept]! > alike[other]![known]!) closest[other] = kept;
    }
  };
  for (;;) {
    const group = mostAlike();
    if (group === null) return [...groups.values()];
    merge(group, closest[group]!);
    await breathe();
  }
}

/**
 * The groups of documents that are about the same thing, each as its documents' indexes
 * with the most typical first. A document is the weights of its words; one that has no
 * word in common with another is in no group.
 */
export async function groupDocuments(
  documents: ReadonlyArray<ReadonlyMap<string, number>>,
  { cut, breathe }: { cut: number; breathe: Breathe },
): Promise<number[][]> {
  const { rows, terms } = weigh(documents);
  const indexes = rows.flatMap((row, index) => (row.length > 0 ? [index] : []));
  const vectors = await shorten(
    indexes.map((index) => rows[index]!),
    terms,
    breathe,
  );
  const groups = await join(vectors, cut, breathe);
  return groups.map((group) => {
    const middle = new Float64Array(vectors[0]!.length);
    for (const at of group) vectors[at]!.forEach((value, axis) => (middle[axis]! += value));
    const fit = new Map(group.map((at) => [at, dot(vectors[at]!, middle)]));
    return group.sort((one, other) => fit.get(other)! - fit.get(one)!).map((at) => indexes[at]!);
  });
}
