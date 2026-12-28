import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { breather } from "../lib/topic-groups.ts";
import { describeTopics, readTopicNames } from "../lib/topic-names.ts";
import { sameGroup, suggest, withoutThread, type StoredFindings } from "../lib/topic-search.ts";
import {
  phraseKey,
  phrasesOf,
  plainText,
  topicWords,
  withoutRepeats,
  withoutTemplates,
} from "../lib/topic-words.ts";
import { findTopics } from "../lib/topics.ts";
import type { Phrase, ThreadText, Topic } from "../lib/topics-contract.ts";
import { gardenThreads, HOUSE_RULES } from "./topic-threads.ts";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const NOW = Date.UTC(2026, 5, 15, 12);

const thread = (id: string, extra: Partial<ThreadText> = {}): ThreadText => ({
  id,
  project: "Garden",
  title: "",
  brief: "",
  typed: [],
  hours: [],
  createdAt: NOW - 30 * DAY_MS,
  isCoordinator: false,
  ...extra,
});
const hoursOf = (daysAgo: readonly number[]) =>
  daysAgo.map((days) => Math.floor((NOW - days * DAY_MS) / HOUR_MS));

type Change = (one: ThreadText, index: number) => Partial<ThreadText>;
/** Everybody works on the garden all the time, and on the greenhouse since this week. */
const garden = (change: Change = () => ({})) =>
  gardenThreads().map(({ id, subject, title, brief }, index) => {
    const isNew = subject === "greenhouse";
    const steady = [1, 8, 15, 22].map((day) => day + (index % 5));
    const daysAgo = isNew ? [index % 3, 3 + (index % 3)] : steady;
    const one = thread(id, { title, brief, hours: hoursOf(daysAgo) });
    return Object.assign(one, change(one, index));
  });
const find = (threads: ThreadText[]) => findTopics({ now: NOW, threads }, async () => {});
const namesIn = ({ topics }: { topics: ReadonlyArray<{ name: string }> }) =>
  topics.map(({ name }) => name).sort();
const NAMES = [
  "Bird camera",
  "Greenhouse vents",
  "Seed catalogue",
  "Shed lock, key card",
  "Watering plan",
];

describe("finding topics", () => {
  it("puts threads about one thing together, under words of their titles", async () => {
    const found = await find(garden());
    assert.deepEqual(namesIn(found), NAMES);
    for (const { name, threadIds } of found.topics) {
      const subjects = new Set(threadIds.map((id) => id.split("_")[1]));
      assert.equal(subjects.size, 1, name);
      assert.ok(threadIds.length >= 6, name);
    }
  });

  it("puts the topic first whose share of the work grows", async () => {
    const [first, ...others] = (await find(garden())).topics;
    assert.equal(first!.name, "Greenhouse vents");
    assert.ok(first!.rise > 1);
    assert.ok(others.every(({ rise }) => rise < 0));
    assert.equal(first!.threadsThisWeek, 8);
    assert.deepEqual(first!.days, [0, 0, 0, 0, 0, 0, 0, 0, 3, 2, 3, 3, 2, 3]);
  });

  it("isn't misled by rules that some of the threads were started with", async () => {
    const threads = garden(({ brief }, index) =>
      index % 5 === 0 ? { brief: brief + HOUSE_RULES } : {},
    );
    const found = await find(threads);
    assert.deepEqual(found, await find(garden()));
  });

  it("leaves coordinators' threads out, and what a project is called", async () => {
    const coordinator = thread("thr_boss", {
      title: "Greenhouse vents coordinator",
      brief: "Look after the greenhouse vents.",
      isCoordinator: true,
    });
    const inProject = garden(({ id }) =>
      id.startsWith("thr_birds") ? { project: "Bird camera" } : {},
    );
    const { topics } = await find([...inProject, coordinator]);
    assert.ok(topics.every(({ threadIds }) => !threadIds.includes("thr_boss")));
    assert.ok(topics.every(({ name }) => !/bird camera/iu.test(name)));
    assert.ok(topics.some(({ name }) => name === "Greenhouse vents"));
  });

  it("doesn't take one project's threads for one topic, though its name is in all", async () => {
    const titles = [
      "Allotment rent is due",
      "Raise the allotment rent",
      "Pay the allotment rent by card",
      "Receipt for the allotment rent",
      "Allotment fence leans",
      "Paint the allotment fence",
      "Height of the allotment fence",
      "Posts for the allotment fence",
    ];
    const allotment = titles.map((title, index) =>
      thread(`thr_allotment_${index}`, { title, project: "Allotment" }),
    );
    assert.deepEqual(namesIn(await find([...garden(), ...allotment])), [
      "Allotment fence",
      "Allotment rent",
      ...NAMES,
    ]);
  });

  it("finds no topics among a few threads, but their phrases", async () => {
    const { topics, phrases } = await find(garden().slice(0, 29));
    assert.deepEqual(topics, []);
    assert.ok(phrases.some(({ text }) => text === "greenhouse vents"));
    assert.deepEqual(await find([]), { topics: [], phrases: [], words: [] });
    // Neither do threads without a word in common, however many there are.
    const letters = [..."abcdefghijklmnopqrstuvwxyzäöüßéè"];
    const strangers = letters.map((letter) => thread(letter, { title: letter.repeat(5) }));
    assert.deepEqual((await find(strangers)).topics, []);
  });

  it("stops when nobody waits for it any more", async () => {
    const stopped = new AbortController();
    const breathe = breather(stopped.signal);
    await breathe();
    stopped.abort();
    const since = performance.now();
    while (performance.now() - since < 60);
    await assert.rejects(breathe());
  });
});

describe("phrases to suggest", () => {
  const HEAPS = [
    "The compost heap smells.",
    "Rats live under the compost heap.",
    "Please turn our compost heap on Monday.",
    "Is a compost heap allowed near a well?",
    "Cover every compost heap with straw.",
  ];
  const phraseIn = async (threads: ThreadText[], text = "compost heap") =>
    (await find(threads)).phrases.find((phrase) => phrase.text === text);

  it("come from two titles or messages, or from five briefs", async () => {
    const inBriefs = HEAPS.map((brief, index) => thread(`thr_${index}`, { brief }));
    assert.deepEqual((await phraseIn(inBriefs))!.threads, [0, 1, 2, 3, 4]);
    assert.equal(await phraseIn(inBriefs.slice(1)), undefined);
    const inTitles = HEAPS.slice(0, 2).map((title, index) => thread(`thr_${index}`, { title }));
    assert.deepEqual((await phraseIn(inTitles))!.threads, [0, 1]);
    assert.equal(await phraseIn(inTitles.slice(1)), undefined);
    const typed = HEAPS.slice(0, 2).map((text, index) =>
      thread(`thr_${index}`, { typed: [{ at: NOW, text }] }),
    );
    assert.deepEqual((await phraseIn(typed))!.threads, [0, 1]);
  });

  it("aren't cut out of a longer one, and are better if they are used now", async () => {
    const titles = ["Rose bed border", "Rose bed border again", "Old rose bed border"];
    const phrasesAfter = async (days: number) => {
      const createdAt = NOW - days * DAY_MS;
      const threads = titles.map((title, index) => thread(`thr_${index}`, { title, createdAt }));
      return (await find(threads)).phrases;
    };
    const [now, later] = [await phrasesAfter(1), await phrasesAfter(40)];
    assert.deepEqual([now[0]!.text, later[0]!.text], ["rose bed border", "rose bed border"]);
    assert.ok(now[0]!.score > 2 * later[0]!.score);
  });

  it("leave out single words that only briefs have, and other forms of a word", async () => {
    const titles = ["Pruning roses", "Pruning the hedge", "Prune apple trees", "Pruning early"];
    const threads = titles.map((title, index) =>
      thread(`thr_${index}`, { title, brief: `${HEAPS[index]} ${"ABCD"[index]} needs gloves.` }),
    );
    const { phrases } = await find([...threads, thread("thr_4", { brief: "Wear gloves." })]);
    assert.deepEqual(
      phrases.map(({ text }) => text),
      ["Pruning"],
    );
  });
});

describe("the words of a thread", () => {
  it("have no code, links, paths, ids and versions in them", () => {
    const text = `Oil the \`gate\` hinge, see https://example.org/hinge/oil and
      /garden/gate/hinge.md for thr_a1b2c3, garden#12, 3f2a9bc1 and v1.2.3-beta.
      \`\`\`\nconst rust = true;\n\`\`\``;
    assert.deepEqual(topicWords(plainText(text)), ["oil", "gate", "hinge"]);
    assert.deepEqual(phrasesOf(plainText(text)), [
      "Oil the gate",
      "Oil the gate hinge",
      "gate",
      "gate hinge",
      "hinge",
    ]);
  });

  it("are the same with an accent in one or two characters, in one or many", () => {
    assert.deepEqual(phrasesOf(plainText("Ku\u0308che")), ["K\u00fcche"]);
    assert.deepEqual(topicWords("Küche, KUCHE"), ["kuche", "kuche"]);
    assert.deepEqual(topicWords("Berries, berry; planted plants"), [
      "berry",
      "berry",
      "plant",
      "plant",
    ]);
    assert.equal(phraseKey("Seed packets"), phraseKey("seed packet"));
  });

  it("make no phrase across a comma, or with a filler word at an end", () => {
    assert.deepEqual(phrasesOf("Paint the fence, then"), ["Paint", "Paint the fence", "fence"]);
    assert.deepEqual(phrasesOf("it is on and off"), []);
  });

  it("don't include sentences of three briefs, also if a few words differ", () => {
    const rules = (name: string) =>
      `Read the notes in the porch, dear ${name}, before you open the gate and start to dig.`;
    const briefs = ["Ann", "Bob", "Cid"].map((name) => `Plant what ${name} likes.\n${rules(name)}`);
    assert.deepEqual(withoutTemplates(briefs), [
      "Plant what Ann likes.",
      "Plant what Bob likes.",
      "Plant what Cid likes.",
    ]);
    assert.match(withoutTemplates(briefs.slice(1))[0]!, /notes in the porch/u);
  });

  it("don't include messages that a script sends, or that are sent all the time", () => {
    const lists = ["shed", "porch", "gate"].map((place) => [
      { text: `Delivery done: ${place}` },
      { text: "go on" },
      { text: `Paint the ${place} green` },
    ]);
    assert.deepEqual(withoutRepeats(lists), [
      [{ text: "Paint the shed green" }],
      [{ text: "Paint the porch green" }],
      [{ text: "Paint the gate green" }],
    ]);
  });
});

const topic = (name: string, threads: number, extra: Partial<Topic> = {}): Topic => ({
  id: `topic_${name}`,
  name,
  phrase: name.toLowerCase(),
  threadIds: Array.from({ length: threads }, (_, index) => `thr_${name}_${index}`),
  projectIds: ["proj_garden"],
  threadsThisWeek: threads,
  days: Array.from({ length: 14 }, () => 0),
  ...extra,
});
const phrase = (text: string, score: number, threads: number[]): Phrase => ({
  text,
  score,
  threads,
});

describe("suggesting a search", () => {
  const known = {
    topics: [topic("Green beans", 4), topic("Greenhouse vents", 9), topic("Greek herbs", 5)],
    phrases: [
      phrase("green paint", 4, [1, 2, 3]),
      phrase("dark green paint", 3, [1, 2, 3]),
      phrase("evergreen", 9, [4, 5]),
      phrase("bright green", 5, [6, 7]),
      phrase("Green beans", 5, [8, 9]),
      phrase("grey-green moss", 2, [10, 11]),
    ],
  };
  const texts = (query: string, limit = 6) => suggest(known, query, limit).map(({ text }) => text);

  it("puts the two largest topics first, then phrases that begin with it", () => {
    assert.deepEqual(texts("gre"), [
      "Greenhouse vents",
      "Greek herbs",
      "Green beans",
      "green paint",
      "bright green",
      "grey-green moss",
    ]);
    assert.deepEqual(texts("gre", 1), ["Greenhouse vents"]);
    const all = suggest(known, "gre", 6);
    assert.deepEqual(
      all.map((one) => one.topic !== null),
      [true, true, false, false, false, false],
    );
    const [first, , , paint] = all;
    assert.deepEqual([first!.topic!.id, first!.threads], ["topic_Greenhouse vents", 9]);
    assert.deepEqual(paint, { text: "green paint", threads: 3, topic: null });
  });

  it("goes on from a later word, whatever the case and the spaces", () => {
    assert.deepEqual(texts("  VENTS"), ["Greenhouse vents"]);
    assert.deepEqual(texts("green   P"), ["green paint"]);
    assert.deepEqual(texts("  "), []);
    assert.deepEqual(texts("reen"), []);
  });
});

describe("topics from one time to the next", () => {
  it("are the same while more than half of the threads in either are in both", () => {
    const group = { id: "topic_1", threadIds: ["a", "b", "c", "e"] };
    assert.equal(sameGroup(["a", "b", "c", "d"], [{ threadIds: ["d"] }, group]), group);
    assert.equal(sameGroup(["a", "b", "f", "d"], [group]), undefined);
    assert.equal(sameGroup(["a", "b", "c", "d", "f", "g"], [group]), undefined);
  });

  it("forget a thread, and what only it and one other had", () => {
    const found = (name: string, threadIds: string[], days: number[]) => ({
      ...topic(name, 0),
      rise: 1,
      threadIds,
      threadsThisWeek: Math.max(...days),
      days,
    });
    const findings: StoredFindings = {
      foundAt: 1,
      threadIds: ["a", "b", "c", "d"],
      topics: [found("Roses", ["a", "b", "c"], [0, 1, 3]), found("Moss", ["b", "d"], [1])],
      phrases: [phrase("rose bed", 2, [0, 1, 2]), phrase("moss", 1, [1, 3])],
      words: ["rose"],
    };
    assert.deepEqual(withoutThread(findings, "b"), {
      foundAt: 1,
      threadIds: ["a", "", "c", "d"],
      // No more threads worked on a day than there are.
      topics: [found("Roses", ["a", "c"], [0, 1, 2])],
      phrases: [phrase("rose bed", 2, [0, 2])],
      words: ["rose"],
    });
    assert.equal(withoutThread(findings, "z"), findings);
  });
});

describe("words for a keyboard", () => {
  const wordsOf = async (...threads: Array<Partial<ThreadText>>) =>
    (await find(threads.map((extra, index) => thread(`t${index}`, extra)))).words;

  it("are those of several titles and first messages, the most common first", async () => {
    const words = await wordsOf(
      { title: "Use CDP in the trellisd", brief: "cdp and cdp" },
      { title: "Trellisd's logs", brief: "The pre-trellisd CDP" },
      { title: "Restart trellisd", brief: "Over cdp, not mossctl" },
      { title: "Is trellisd up?", brief: "mossctl" },
    );
    assert.deepEqual(words.slice(0, 2), ["trellisd", "cdp"]);
    assert.ok(!words.includes("mossctl"));
  });

  it("are no typos that only the user makes, no contractions, code or links", async () => {
    const typed = [{ at: NOW, text: "teh roses" }];
    const brief = "See https://example.com/qzx and `x`.\n```\nfoobarbaz\n```\n";
    const words = await wordsOf(
      { typed, brief: `${brief} Don't prune roses` },
      { typed, brief: `${brief} Prune moss, don't wait` },
      { typed, brief: `${brief} Who can prune? Don't ask` },
    );
    assert.deepEqual(words, ["and", "prune", "see"]);
  });
});

describe("names from a small model", () => {
  it("are asked for with a few titles, each on one line", () => {
    const titles = Array.from({ length: 20 }, (_, index) => `Rose ${index}\n${"x".repeat(200)}`);
    const lines = describeTopics([
      { threadIds: titles, titles, projects: ["Garden", "Shed"] },
      { threadIds: ["a", "b"], titles: ["Moss"], projects: ["Roof"] },
    ]).split("\n");
    assert.equal(lines[0], "Topic 0 (20 threads in Garden, Shed)");
    assert.equal(lines[1], `- Rose 0 ${"x".repeat(93)}`);
    assert.deepEqual(lines.slice(12), [
      `- Rose 11 ${"x".repeat(92)}`,
      "",
      "Topic 1 (2 threads in Roof)",
      "- Moss",
    ]);
  });

  it("are read from what it answers, whatever is around them", () => {
    const answer = `Here you are:\n\`\`\`json\n[{"id": 0, "name": " Rose  beds ", "mixed": false},
      {"id": 1, "name": "Odds and ends", "mixed": true}, {"id": 2, "name": "Moss"},
      {"id": 3, "name": ""}, {"id": 4, "name": "${"long ".repeat(20)}"}, {"name": "No id"}]\n\`\`\``;
    assert.deepEqual(
      [...readTopicNames(answer)],
      [
        [0, { name: "Rose beds", isMixed: false }],
        [1, { name: "Odds and ends", isMixed: true }],
        [2, { name: "Moss", isMixed: false }],
      ],
    );
    for (const none of [
      "",
      "I can't.",
      "[{",
      '[{"id": 0',
      "[1, null]",
      '{"id": 0, "name": "Moss"}',
    ]) {
      assert.equal(readTopicNames(none).size, 0, none);
    }
  });
});
