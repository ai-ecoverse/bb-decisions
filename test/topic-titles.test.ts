import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Titles } from "../lib/topic-titles.ts";

const titlesOf = (lists: readonly string[][]) =>
  new Titles(lists.flat().map((title) => ({ title, project: "Garden" })));
/** The places of each list's titles among all. */
const groupsOf = (lists: readonly string[][]) => {
  let from = 0;
  return lists.map((list) => list.map(() => from++));
};
/** What the first list is called, among all the others. */
const nameOf = (...lists: string[][]) => titlesOf(lists).name(groupsOf(lists)[0]!)?.name ?? null;
const ROSES = ["Water roses", "Prune roses", "Roses in pots", "Sell roses"];

describe("a topic's name", () => {
  it("is left out if it stands in too few titles", () => {
    const dates = ["Swing for Ann", "Swing for Bob", "Paint", "Dig", "Rake", "Mow", "Weed"];
    assert.equal(nameOf(dates, ROSES), null);
    assert.equal(nameOf(dates.slice(0, 4), ROSES), null, "Half is too few for one word");
    assert.equal(nameOf(dates.slice(0, 3), ROSES), "Swing");
    // The name of something says more than a word.
    const parts = dates.slice(0, 4).map((title) => title.replace("Swing", "tip-kart"));
    assert.equal(nameOf(parts, ROSES), "tip-kart");
  });

  it("is a longer phrase if most titles with the word have it", () => {
    const fences = ["Paint the picket fence", "Picket fence leans", "Fence by the road"];
    assert.equal(nameOf(fences, ROSES), "Picket fence");
    assert.equal(nameOf([...fences, "Fence off", "Old fence", "Fence dog"], ROSES), "Fence");
  });

  it("isn't a word that only says what is done", () => {
    const verbs = ["Investigate the pond", "Investigate rust", "Investigate moles", "Pond freezes"];
    assert.equal(nameOf(verbs, ROSES), null);
    assert.equal(nameOf([...verbs, "Pond leaks", "Clean pond"], ROSES), "Pond");
  });

  it("has no capital if titles never start with one", () => {
    assert.equal(nameOf(["owfs: read", "owfs: write", "Mount owfs"], ROSES), "owfs");
    assert.equal(nameOf(["bean soup", "bean stew", "Beans on toast"], ROSES), "Bean");
  });
});

describe("topics with the same words", () => {
  const boxes = ["Bird box roof", "Bird box hole", "Bird box paint", "Bird box nail"];

  it("become one", () => {
    const owls = ["Bird box for owls", "Second bird box for owls", "Owls at dusk", "Owls nest"];
    const lists = [boxes, ROSES, owls];
    const joined = titlesOf(lists).join(groupsOf(lists));
    assert.deepEqual(joined, [
      [0, 1, 2, 3, 8, 9, 10, 11],
      [4, 5, 6, 7],
    ]);
  });

  it("stay apart if only a few titles have them, or others do too", () => {
    const owls = ["Owls at dusk", "Owls nest", "Owl song", "Owl feathers", "Bird box for owls"];
    const few = [boxes, owls];
    assert.equal(titlesOf(few).join(groupsOf(few)).length, 2);
    const hedges = ["Bird box in the hedge", "Hedge and bird box", "Trim the hedge", "Hedge gap"];
    const elsewhere = ["Bird box one", "Bird box two", "Bird box three", "Bird box four"];
    const strangers = titlesOf([boxes, hedges, elsewhere]);
    assert.equal(strangers.join(groupsOf([boxes, hedges])).length, 2);
  });
});
