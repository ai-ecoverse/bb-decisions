import { createHash } from "node:crypto";
import { describe, expect, test } from "bun:test";
import {
  applyCardAction,
  cardFromInput,
  decisionCardInputSchema,
  quoted,
  storedCardSchema,
  type DecisionCardInput,
} from "../lib/decisions";
import {
  confirmedItems,
  filledInDevices,
  findRepeats,
  keepIds,
  keepPutOff,
  readFinished,
  rememberFinished,
  unmatchedQuotes,
  withRelisted,
  FINISHED_ITEMS_KEY,
} from "../lib/finished-items";
import { markdownOf, plainWords, readText, textParts } from "../lib/links";
import { cardItems } from "../lib/queue";

const ACCESS = "https://appstoreconnect.apple.com/access/users";
const words = "Delete the expired invitation in Users and Access";
const marked = `Delete the expired invitation in [Users and Access](${ACCESS})`;

/** What a text says, with each link's words cut out of it by its numbers. */
const read = (source: string) => {
  const { text, links } = readText(source);
  return [text, ...links.map(({ at, length, url }) => [text.substring(at, at + length), url])];
};

describe("reading a text", () => {
  test("the contract's example", () => {
    expect(readText(marked)).toEqual({
      text: words,
      links: [{ at: 33, length: 16, url: ACCESS }],
      problems: [],
    });
  });

  test("a text without links stays exactly as it is", () => {
    for (const text of [
      "Sign the CLA",
      "Keep **bold**, `code` and \\[brackets\\]",
      "Pick [A] or [B] (see below)",
      "An open [ or ] is fine, and so is ](",
      "Copy s3://old to s3://new",
      "Open bbvision://settings by hand",
      "It starts with https:// or http://",
      "Clone git+https://x.com/y.git",
      "Open C:\\[new]\\file",
      "x\\",
      "",
    ]) {
      expect(readText(text)).toEqual({ text, links: [], problems: [] });
    }
  });

  test.each<[string, ReturnType<typeof read>]>([
    // Where links can stand.
    [
      "[A](https://a.b/) and [C](http://c.d/)",
      ["A and C", ["A", "https://a.b/"], ["C", "http://c.d/"]],
    ],
    ["[A](https://a.b/)[C](https://c.d/)", ["AC", ["A", "https://a.b/"], ["C", "https://c.d/"]]],
    ["**[A](https://a.b/)**.", ["**A**.", ["A", "https://a.b/"]]],
    ["Two\n[lines\nhere](https://a.b/)", ["Two\nlines\nhere", ["lines\nhere", "https://a.b/"]]],
    // UTF-16 units: an emoji has two, a family eleven.
    ["👩‍👩‍👧‍👦 Für [Zoë 🎉](https://a.b/) ü", ["👩‍👩‍👧‍👦 Für Zoë 🎉 ü", ["Zoë 🎉", "https://a.b/"]]],
    ["🎉 https://a.b/ 🎉", ["🎉 https://a.b/ 🎉", ["https://a.b/", "https://a.b/"]]],
    // The words.
    ["[a [b] c](https://a.b/)", ["a [b] c", ["a [b] c", "https://a.b/"]]],
    ["[[a]](https://a.b/)", ["[a]", ["[a]", "https://a.b/"]]],
    ["[a \\] b](https://a.b/)", ["a ] b", ["a ] b", "https://a.b/"]]],
    ["[a \\[b\\]](https://a.b/)", ["a [b]", ["a [b]", "https://a.b/"]]],
    ["[`f[`](https://a.b/)", ["`f[`", ["`f[`", "https://a.b/"]]],
    ["in [ here ](https://a.b/)", ["in here", ["here", "https://a.b/"]]],
    ["[](https://a.b/c)", ["https://a.b/c", ["https://a.b/c", "https://a.b/c"]]],
    ["[ ](https://a.b)", ["https://a.b", ["https://a.b", "https://a.b/"]]],
    ["[https://a.b](https://a.b/c)", ["https://a.b", ["https://a.b", "https://a.b/c"]]],
    // The address.
    ["[A](HTTPS://A.b/C)", ["A", ["A", "https://a.b/C"]]],
    ["[A]( https://a.b/ )", ["A", ["A", "https://a.b/"]]],
    ['[A](https://a.b/ "a \\" ) title")', ["A", ["A", "https://a.b/"]]],
    ["[A](https://a.b/ 'title').", ["A.", ["A", "https://a.b/"]]],
    ["[A](<https://a.b/c d>)", ["A", ["A", "https://a.b/c%20d"]]],
    ["[A](https://a.b/x_(y))", ["A", ["A", "https://a.b/x_(y)"]]],
    ["([A](https://a.b/x))", ["(A)", ["A", "https://a.b/x"]]],
    ["[A](https://a.b/x\\_y\\))", ["A", ["A", "https://a.b/x_y)"]]],
    ["[A](https://müller.de/ä)", ["A", ["A", "https://xn--mller-kva.de/%C3%A4"]]],
    ["[A](https://a.b/?q[]=1&r=2#s)", ["A", ["A", "https://a.b/?q[]=1&r=2#s"]]],
    // Brackets that make no link.
    ["\\[A](https://a.b/)", ["\\[A](https://a.b/)", ["https://a.b/", "https://a.b/"]]],
    ["[A] (https://a.b/)", ["[A] (https://a.b/)", ["https://a.b/", "https://a.b/"]]],
    ["[A][https://a.b/]", ["[A][https://a.b/]", ["https://a.b/", "https://a.b/"]]],
    ["a [b [A](https://a.b/)", ["a [b A", ["A", "https://a.b/"]]],
  ])("%s", (source, expected) => {
    expect(read(source)).toEqual(expected);
    expect(readText(source).problems).toEqual([]);
  });

  test.each<[string, ...string[]]>([
    ["See https://a.b/c.", "https://a.b/c"],
    [
      "https://a.b/c, https://d.e/f; and http://g.h/i!",
      "https://a.b/c",
      "https://d.e/f",
      "http://g.h/i",
    ],
    ["(https://a.b/c)", "https://a.b/c"],
    ["(see https://a.b/x_(y)).", "https://a.b/x_(y)"],
    ["(https://a.b/c)and", "https://a.b/c"],
    ["[https://a.b/c]", "https://a.b/c"],
    ["https://a.b/?f[x]=1.", "https://a.b/?f[x]=1"],
    ['“https://a.b/c” and "https://d.e/f"', "https://a.b/c", "https://d.e/f"],
    ["**https://a.b/c** _https://d.e/f_", "https://a.b/c", "https://d.e/f"],
    ["Is it https://a.b/c?", "https://a.b/c"],
    ["https://a.b/c…", "https://a.b/c"],
    ["https://a.b/c's page", "https://a.b/c"],
    ["https://a.b/Ohm's_law", "https://a.b/Ohm's_law"],
    ["https://a.b/c—then", "https://a.b/c"],
    ["开 https://a.b/c。好", "https://a.b/c"],
    ["https://a.b/(", "https://a.b/"],
    ["https://a.b/<id>", "https://a.b/"],
    ["https://a.b/\nhttps://c.d/", "https://a.b/", "https://c.d/"],
    ["http://localhost:3000/x and http://[::1]:80/", "http://localhost:3000/x", "http://[::1]:80/"],
  ])("bare: %s", (source, ...addresses) => {
    const { text, links, problems } = readText(source);
    expect(text).toBe(source);
    expect(links.map(({ at, length }) => text.substring(at, at + length))).toEqual(addresses);
    expect(problems).toEqual([]);
  });

  test("an address in angle brackets loses them", () => {
    expect(read("Open <https://a.b/c>.")).toEqual([
      "Open https://a.b/c.",
      ["https://a.b/c", "https://a.b/c"],
    ]);
  });

  test("a Markdown link right after a bare address is one of its own", () => {
    expect(read("https://a.b/[C](https://c.d/)")).toEqual([
      "https://a.b/C",
      ["https://a.b/", "https://a.b/"],
      ["C", "https://c.d/"],
    ]);
  });

  test("there are no links in code", () => {
    for (const text of [
      "`[a](https://a.b/)`",
      "`` ` https://a.b/ ``",
      "```\n[a](bb://x)\nhttps://a.b/\n```",
      "Fix `handlers[0](event)`",
    ]) {
      expect(readText(text)).toEqual({ text, links: [], problems: [] });
    }
    // A backtick that nothing closes, or one with a backslash, begins no code.
    expect(read("a ` [b](https://a.b/)")).toEqual(["a ` b", ["b", "https://a.b/"]]);
    expect(read("\\`[b](https://a.b/)`")).toEqual(["\\`b`", ["b", "https://a.b/"]]);
  });

  test("reading the plain words again changes nothing", () => {
    for (const source of [marked, "[](https://a.b) x", "\\[a\\](https://a.b/)", "<https://a.b/>"]) {
      expect(plainWords(plainWords(source))).toBe(plainWords(source));
    }
  });

  test("what can't be a link stays as it was written, and says why once", () => {
    for (const [source, problem, ...links] of [
      ["[Open](bbvision://settings)", "bbvision:"],
      ["[Open](BB://thread/1)", "bb:"],
      ["[Open](javascript:alert(1))", "javascript:"],
      ["[Write](mailto:a@b.c)", "mailto:"],
      ["[Read](file:///a/b.md)", "file:"],
      ["[Read](docs/plan.md)", "“docs/plan.md”, which isn't a web address"],
      ["[Read](#part)", "“#part”"],
      ["[Read]()", "has no address"],
      ["handlers[0](event)", "backticks"],
      ["[A](https://)", "isn't a complete web address"],
      ["![Screen](https://a.b/c.png)", "`contextImages`", "https://a.b/c.png"],
      [
        "[![S](https://a.b/c.png)](https://d.e/)",
        "a picture in its words",
        "https://a.b/c.png",
        "https://d.e/",
      ],
      ["[a [b](https://a.b/) c](https://d.e/)", "another link", "https://a.b/", "https://d.e/"],
      ["[A](https://a.b/c d)", "%20", "https://a.b/c"],
      ["[A](https://a.b/c", "“)” has to end its address", "https://a.b/c"],
    ] as const) {
      const result = readText(source);
      expect(result.text).toBe(source);
      expect(result.links.map(({ at, length }) => source.substr(at, length))).toEqual([...links]);
      expect(result.problems).toHaveLength(1);
      expect(result.problems[0]).toContain(problem);
    }
  });

  test("an address has 2,048 characters at most", () => {
    const address = (length: number) => "https://a.b/".padEnd(length, "x");
    expect(readText(`[A](${address(2048)})`)).toMatchObject({ text: "A", problems: [] });
    expect(readText(`[A](${address(2049)})`).problems[0]).toContain("2049 characters");
    // As it is sent on, where an umlaut has six.
    expect(readText(`[A](${address(2047)}ü)`).problems[0]).toContain("2053 characters");
  });

  test("a long run of brackets is read quickly", () => {
    const started = performance.now();
    readText(`${"[".repeat(8000)}](`);
    readText("[a](".repeat(2000));
    readText("`a``".repeat(2000));
    readText(`https://a.b/${".".repeat(8000)}x`);
    expect(performance.now() - started).toBeLessThan(3000);
  });

  test("a text is cut at its links", () => {
    const { text, links } = readText("🎉 [A](https://a.b/)[B](https://c.d/), done");
    expect(textParts(text, links)).toEqual([
      { at: 0, words: "🎉 " },
      { at: 3, words: "A", url: "https://a.b/" },
      { at: 4, words: "B", url: "https://c.d/" },
      { at: 5, words: ", done" },
    ]);
    expect(textParts("Sign it")).toEqual([{ at: 0, words: "Sign it" }]);
  });
});

describe("a card with links", () => {
  const parse = (input: Record<string, unknown>) =>
    decisionCardInputSchema.safeParse({ summary: "s", ...input });
  const refusal = (input: Record<string, unknown>) =>
    parse(input).error?.issues.map(({ path, message }) => `${path.join(".")}: ${message}`) ?? [];
  const link = (length: number) => `[${"w".repeat(length)}](${ACCESS})`;

  test("every text can have them, but not the options", () => {
    const input = {
      summary: marked,
      questions: [{ question: marked, options: ["Yes", "`[no](https://a.b/)`"] }],
      nextSteps: [marked],
      looseEnds: [marked],
      relistLooseEnds: ["See https://a.b/"],
    };
    expect(refusal(input)).toEqual([]);
    for (const option of ["[Yes](https://a.b/)", "https://a.b/", "[Yes](bb://x)"]) {
      const [why, ...more] = refusal({ questions: [{ question: "?", options: [option, "No"] }] });
      expect(more).toEqual([]);
      expect(why).toStartWith("questions.0.options.0: An option can't have a link.");
      expect(why).toContain("into the text of the question");
    }
  });

  test("a wrong address names the item and what to do", () => {
    expect(refusal({ looseEnds: ["Rest", "Go to [the thread](bb://threads/thr_1)"] })).toEqual([
      "looseEnds.1: The link “the thread” goes to a bb: address, which a card can't open. Only links to https:// and http:// addresses work there. Give one, or write the words without a link.",
    ]);
    for (const [field, value] of Object.entries({
      summary: "[a](bbvision://x)",
      questions: [{ question: "[a](bbvision://x)" }],
      nextSteps: ["[a](bbvision://x)"],
      relistLooseEnds: ["[a](bbvision://x)"],
    })) {
      expect(refusal({ [field]: value })[0]).toMatch(new RegExp(`^${field}.*bbvision:`));
    }
  });

  test("five links in one item are too many, four in each are fine", () => {
    const links = (count: number) => Array.from({ length: count }, () => link(1)).join(" ");
    expect(refusal({ nextSteps: [links(4)], looseEnds: [links(4), links(4)] })).toEqual([]);
    expect(refusal({ looseEnds: [links(5)] })).toEqual([
      "looseEnds.0: It has 5 links, and 4 fit. Leave some out, or make several items of it.",
    ]);
  });

  test("only the plain words count as its length", () => {
    for (const [max, put] of [
      [200, (text: string) => ({ looseEnds: [text] })],
      [200, (text: string) => ({ nextSteps: [text] })],
      [200, (text: string) => ({ relistLooseEnds: [text] })],
      [300, (text: string) => ({ questions: [{ question: text }] })],
      [600, (text: string) => ({ summary: text })],
    ] as const) {
      expect(refusal(put(link(max)))).toEqual([]);
      expect(refusal(put(link(max + 1)))[0]).toContain(`${max + 1} characters, and ${max} fit`);
      expect(refusal(put("w".repeat(max + 1)))[0]).toContain(`${max} fit`);
    }
    // A bare address is its own words.
    expect(refusal({ looseEnds: ["https://a.b/".padEnd(201, "x")] })[0]).toContain("200 fit");
    const longest = `[A](${"https://a.b/".padEnd(2048, "x")} "title")`;
    expect(refusal({ looseEnds: [Array.from({ length: 4 }, () => longest).join(" ")] })).toEqual(
      [],
    );
  });

  test("its items have plain words and links, and the agent hears the words", () => {
    const card = cardFromInput(
      {
        summary: `Read [it](${ACCESS})`,
        questions: [{ question: `Keep [it](${ACCESS})?` }],
        nextSteps: [`Merge [PR 12](${ACCESS})`],
        looseEnds: [marked, "Rest"],
        notifyWhenDone: [marked],
      },
      1,
    );
    expect(card).toMatchObject({
      summary: "Read it",
      summaryLinks: [{ at: 5, length: 2, url: ACCESS }],
      items: [
        { text: "Keep it?", links: [{ at: 5, length: 2, url: ACCESS }] },
        { text: "Merge PR 12", links: [{ at: 6, length: 5, url: ACCESS }] },
        { text: words, links: [{ at: 33, length: 16, url: ACCESS }], notifyWhenDone: true },
        { text: "Rest" },
      ],
    });
    expect("links" in card.items[3]!).toBe(false);
    const said = (id: string, action: Parameters<typeof applyCardAction>[2]) =>
      applyCardAction(card, id, action)!.message;
    expect(said("q0", { kind: "answer", answer: "Yes" })).toBe("Answer to “Keep it?”: Yes");
    expect(said("n0", { kind: "run" })).toBe("Go ahead: Merge PR 12");
    expect(said("n0", { kind: "notNow" })).toBe(
      "Not now, leave this until I ask for it: Merge PR 12",
    );
    expect(said("l0", { kind: "done" })).toBe(`Done: ${words}`);
    expect(said("l0", { kind: "handBack" })).toBe(`Please take care of this: ${words}`);
    // Stored and read again it's the same.
    expect(storedCardSchema.parse(JSON.parse(JSON.stringify(card)))).toEqual(card);
  });

  test("quotes match with or without the Markdown", () => {
    const base = { summary: "s", looseEnds: [marked, "Sign it"] };
    for (const item of [
      marked,
      words,
      `Delete the expired invitation in [Users and Access](http://x.y)`,
    ]) {
      const input: DecisionCardInput = {
        ...base,
        notifyWhenDone: [item],
        looseEndDevices: [{ item, devices: ["mac"] }],
        notRepeats: [item],
      };
      expect(parse(input).success).toBe(true);
      const card = cardFromInput(input, 1);
      expect(unmatchedQuotes(input, card)).toEqual([]);
      expect(card.items[0]).toMatchObject({ devices: ["mac"], notifyWhenDone: true });
      expect(card.items[1]!.devices).toBeUndefined();
      expect(confirmedItems(input)).toEqual([words]);
      // The device that an item begins with is filled in only where none is quoted.
      const mac = cardFromInput(
        { summary: "s", looseEnds: ["On your Mac, open [it](https://a.b/)"] },
        1,
      );
      const quoted = (text: string) => ({
        summary: "s",
        looseEndDevices: [{ item: text, devices: [] }],
      });
      expect(filledInDevices({ summary: "s" }, mac)).toHaveLength(1);
      expect(filledInDevices(quoted("On your Mac, open it"), mac)).toEqual([]);
      expect(filledInDevices(quoted("On your Mac, open [it](https://a.b/)"), mac)).toEqual([]);
    }
    const input = { ...base, notifyWhenDone: ["Delete [it](https://a.b/)"] };
    expect(unmatchedQuotes(input, cardFromInput(input, 1))).toEqual([
      { field: "notifyWhenDone", texts: ["Delete [it](https://a.b/)"] },
    ]);
    // And one that is listed again on purpose is listed once, whichever way it is written.
    const relisted = withRelisted({ ...base, relistLooseEnds: [words] });
    expect(relisted.looseEnds).toEqual([marked, "Sign it"]);
  });
});

describe("an item is its plain words", () => {
  const base = { threadId: "t", projectId: "p", projectName: null, title: "T", coordinator: null };
  const idsOf = (card: ReturnType<typeof cardFromInput>) =>
    cardItems(base, card).map(({ entry }) => entry.id);
  const post = (...looseEnds: string[]) => cardFromInput({ summary: "s", looseEnds }, 2);
  const stored = (summary: string, ...texts: string[]) =>
    storedCardSchema.parse({
      version: 1,
      postedAt: 1,
      summary,
      items: texts.map((text, index) => ({ id: `l${index}`, kind: "loose", text, state: "open" })),
    });

  test("a link, or another one, changes neither its id nor that it's put off or finished", () => {
    const plain = post(words);
    for (const next of [
      post(marked),
      post(`Delete the expired invitation in [Users and Access](https://a.b/)`),
    ]) {
      expect(idsOf(next)).toEqual(idsOf(plain));
      const off = applyCardAction(plain, "l0", { kind: "later", until: 50 })!.card;
      expect(keepPutOff(next, off, 49).items[0]).toMatchObject({ laterUntil: 50, text: words });
      const done = applyCardAction(plain, "l0", { kind: "done" })!.card;
      const finished = rememberFinished([], done.items[0]!, 1);
      expect(findRepeats(next, done, finished, [])).toHaveLength(1);
      expect(
        findRepeats(next, done, finished, confirmedItems({ summary: "s", notRepeats: [marked] })),
      ).toEqual([]);
    }
  });

  test("a card from before is read the same way, and its items keep their ids", () => {
    const bare = "Sign in at https://a.b/c.";
    const code = "[Open](bbvision://x)";
    const many = Array.from({ length: 5 }, (_, index) => `[${index}](https://a.b/)`).join(" ");
    const card = stored(`Read https://a.b/. ${marked}`, words, marked, bare, code, many);
    expect(card.summary).toBe(`Read https://a.b/. ${words}`);
    expect(card.summaryLinks).toHaveLength(2);
    expect(card.items.map(({ text }) => text)).toEqual([words, words, bare, code, "0 1 2 3 4"]);
    expect(card.items.map(({ links }) => links?.length ?? 0)).toEqual([0, 1, 1, 0, 4]);
    // The ids are those of the texts as they were posted.
    const before = [words, marked, bare, code, many].map(
      (text) =>
        `card:t:${createHash("sha256").update(`loose\n${text}`).digest("hex").slice(0, 16)}`,
    );
    expect(idsOf(card)).toEqual(before);
    // Also once the user did something on the card, which stores it as it was read.
    const next = applyCardAction(card, "l0", { kind: "done" })!.card;
    const again = storedCardSchema.parse(JSON.parse(JSON.stringify(next)));
    expect(again).toEqual(next);
    expect(idsOf(again)).toEqual(before.slice(1));
  });

  test("an item from before keeps its id when it's listed again, and still counts as put off", () => {
    const old = applyCardAction(stored("s", marked), "l0", { kind: "later", until: 50 })!.card;
    for (const next of [post("Sign it", marked), post("Sign it", words)]) {
      const kept = keepIds(keepPutOff(next, old, 49), old);
      expect(idsOf(kept)[1]).toBe(idsOf(old)[0]!);
      expect(kept.items[1]!.laterUntil).toBe(50);
      expect(idsOf(kept)[0]).toBe(idsOf(post("Sign it"))[0]!);
    }
    expect(keepIds(post(marked), null)).toEqual(post(marked));
  });

  test("what was finished before links were taken out is known by its words", () => {
    const finished = readFinished(
      { [FINISHED_ITEMS_KEY]: [{ kind: "loose", text: marked, state: "done", at: 1, told: true }] },
      null,
      2,
    );
    expect(finished[0]!.text).toBe(words);
    expect(findRepeats(post(words), null, finished, [])).toHaveLength(1);
  });
});

describe("a text with its links again", () => {
  const again = (source: string) => {
    const { text, links } = readText(source);
    return markdownOf(text, links);
  };

  test("is what the agent wrote", () => {
    for (const source of [
      "No link at all",
      marked,
      "[PR 12](https://a.b/12) after [PR 13](https://a.b/13), then [PR 14](https://a.b/14).",
      "🎉 Prüfe die 👩‍👩‍👧 [Größe der Kugel 🔮](https://a.b/%C3%BC) für [später](https://a.b/s)",
      "Read https://a.b/c first",
      String.raw`See [the \[draft\]](https://a.b/c)`,
      "See [the wiki](<https://a.b/Orb_(toy)>)",
      "Two lines\n\nwith [a link](https://a.b/c)",
    ]) {
      expect(again(source)).toBe(source);
    }
  });

  test("keeps an address as it is, but not one that leads elsewhere", () => {
    expect(again("Open <https://a.b>")).toBe("Open https://a.b");
    expect(again("Open [https://a.b](https://c.d/)")).toBe("Open [https://a.b](https://c.d/)");
  });

  test("goes into the quote", () => {
    const source = "Über 🔮:\n[PR 12](https://a.b/12) and [PR 13](https://a.b/13)";
    const { text, links } = readText(source);
    expect(quoted({ text, links })).toBe(
      "> Über 🔮:\n> [PR 12](https://a.b/12) and [PR 13](https://a.b/13)",
    );
  });
});
