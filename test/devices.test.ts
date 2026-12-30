import { describe, expect, test } from "bun:test";
import {
  applyCardAction,
  cardFromInput,
  decisionCardInputSchema,
  splitByDevice,
  storedCardSchema,
  type DecisionCardInput,
} from "../lib/decisions";
import { deviceNames, deviceOf, isForDevice, openingDevice, type Device } from "../lib/devices";
import {
  findRepeats,
  isUnchangedRepost,
  keepPutOff,
  rejectedCard,
  rememberFinished,
  unmatchedQuotes,
  withRelisted,
} from "../lib/finished-items";

const update = "Update the app in TestFlight";
const card = (input: Partial<DecisionCardInput>, at = 1) =>
  cardFromInput(withRelisted({ summary: "s", ...input }), at);
const on = (item: string, ...devices: Device[]) => ({ looseEndDevices: [{ item, devices }] });
const devicesOf = (posted: ReturnType<typeof card>) => posted.items.map((item) => item.devices);

describe("what an agent says about devices", () => {
  const parse = (looseEndDevices: unknown) =>
    decisionCardInputSchema.safeParse({ summary: "s", looseEnds: [update], looseEndDevices });

  test("a known device passes; an unknown one, another shape and too many are refused", () => {
    expect(parse([{ item: update, devices: ["iphone", "car"] }]).success).toBe(true);
    expect(parse([{ item: update, devices: [] }]).success).toBe(true);
    const unknown = parse([{ item: update, devices: ["iphone", "tv"] }]);
    expect(unknown.success).toBe(false);
    // The agent reads which ones there are.
    expect(unknown.error!.message).toContain("vision");
    expect(parse([{ item: update, devices: "iphone" }]).success).toBe(false);
    expect(parse([{ item: update, devices: ["mac"], os: "macOS" }]).success).toBe(false);
    expect(
      parse(Array.from({ length: 7 }, () => ({ item: update, devices: ["mac"] }))).success,
    ).toBe(false);
  });

  test("the quoted loose end gets them, each once and in one order, and nothing else does", () => {
    const posted = card({
      questions: [{ question: update }],
      nextSteps: [update],
      looseEnds: [update, "Sign the CLA"],
      ...on(update, "mac", "iphone", "mac"),
    });
    expect(devicesOf(posted)).toEqual([undefined, undefined, ["iphone", "mac"], undefined]);
  });

  test("a loose end that is listed again on purpose can have them", () => {
    expect(devicesOf(card({ relistLooseEnds: [update], ...on(update, "ipad") }))).toEqual([
      ["ipad"],
    ]);
  });

  test("a quote that matches no loose end is named with its field", () => {
    const input = {
      summary: "s",
      nextSteps: ["Merge it"],
      looseEnds: [update],
      notifyWhenDone: ["Sign it"],
      looseEndDevices: [
        { item: update, devices: ["mac" as const] },
        { item: "Merge it", devices: ["mac" as const] },
      ],
    };
    expect(unmatchedQuotes(input, card(input))).toEqual([
      { field: "notifyWhenDone", texts: ["Sign it"] },
      { field: "looseEndDevices", texts: ["Merge it"] },
    ]);
  });
});

describe("a loose end that begins with its device", () => {
  test.each<[string, Device]>([
    ["On your Mac, run the update", "mac"],
    ["On the iPhone, update to 1.4 (2010)", "iphone"],
    ["On your iPad, turn the sheet", "ipad"],
    ["On your Vision Pro, open the timeline", "vision"],
    ["On your Apple Vision Pro, open the timeline", "vision"],
    ["On the watch, answer the question", "watch"],
    ["on the mac, sign in", "mac"],
    ["On your Mac, open the iPhone simulator and look at it", "mac"],
    ["On your Mac, iPad mirroring should start", "mac"],
    ["On the iPhone, open the app, then the Mac's too", "iphone"],
  ])("%p is for one", (text, device) => {
    expect(openingDevice(text)).toBe(device);
  });

  test.each([
    "Update the iPhone app in TestFlight",
    "Check on your Mac, please",
    "On your Mac mini, run the update",
    "On your Mac run the update",
    "On a Mac, run the update",
    "On the iPhone and iPad, update the app",
    "On your Mac, iPhone and iPad, update the app",
    "On the iPhone, the iPad, and the watch, update the app",
    "On the iPhone, or the iPad, update the app",
    "On your Mac, and on your iPhone, sign in",
    "On your computer, run the update",
    "On the web, sign in",
    "In the car, start the app",
    "Auf dem iPhone, aktualisiere die App",
    "Accept that nothing on the watch, or near it, was tested",
  ])("%p isn't clear", (text) => {
    expect(openingDevice(text)).toBeNull();
  });

  const mac = "On your Mac, run the update";

  test("has it, unless its agent says otherwise", () => {
    expect(devicesOf(card({ looseEnds: [mac] }))).toEqual([["mac"]]);
    expect(devicesOf(card({ looseEnds: [mac], ...on(mac, "mac", "ipad") }))).toEqual([
      ["ipad", "mac"],
    ]);
    expect(devicesOf(card({ looseEnds: [mac], ...on(mac) }))).toEqual([[]]);
  });

  test("is only a loose end: a question or a step about a Mac can be answered anywhere", () => {
    expect(devicesOf(card({ questions: [{ question: mac }], nextSteps: [mac] }))).toEqual([
      undefined,
      undefined,
    ]);
  });

  test("has it on a card that was open before, and an agent's empty list stays", () => {
    const stored = {
      version: 1,
      postedAt: 1,
      summary: "s",
      items: [
        { id: "l0", kind: "loose", text: mac, state: "open" },
        { id: "l1", kind: "loose", text: mac, state: "open", devices: [] },
        { id: "n0", kind: "next", text: mac, state: "open" },
      ],
    };
    expect(devicesOf(storedCardSchema.parse(stored))).toEqual([["mac"], [], undefined]);
  });
});

describe("an item whose devices change is the same item", () => {
  const plain = card({ looseEnds: [update] });
  const changed = card({ looseEnds: [update], ...on(update, "iphone") }, 2);

  test("it stays put off", () => {
    const off = applyCardAction(plain, "l0", { kind: "later", until: 50 })!.card;
    const next = keepPutOff(changed, off, 49);
    expect(next.items[0]).toMatchObject({ laterUntil: 50, devices: ["iphone"] });
    // And back again.
    expect(keepPutOff(plain, next, 49).items[0]!.laterUntil).toBe(50);
  });

  test("it stays finished", () => {
    const done = applyCardAction(plain, "l0", { kind: "done" })!.card;
    const finished = rememberFinished([], done.items[0]!, 1);
    const repeats = findRepeats(changed, done, finished, []);
    expect(repeats.map(({ finished: { text } }) => text)).toEqual([update]);
    // The way through a rejection doesn't go by them either.
    const rejected = rejectedCard(plain, findRepeats(plain, done, finished, []), 1);
    expect(isUnchangedRepost(rejected, changed, repeats, 2)).toBe(true);
  });

  test("what is done about it leaves them alone", () => {
    for (const kind of ["done", "handBack"] as const) {
      expect(applyCardAction(changed, "l0", { kind })!.card.items[0]!.devices).toEqual(["iphone"]);
    }
  });
});

describe("the device a page is open on", () => {
  const safari = (system: string) =>
    `Mozilla/5.0 (${system}) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15`;
  test.each<[string, number, Device | null]>([
    [safari("Macintosh; Intel Mac OS X 10_15_7"), 0, "mac"],
    [safari("Macintosh; Intel Mac OS X 10_15_7"), 5, "ipad"],
    [safari("iPad; CPU OS 26_0 like Mac OS X"), 5, "ipad"],
    [safari("iPhone; CPU iPhone OS 26_0 like Mac OS X"), 5, "iphone"],
    [safari("Windows NT 10.0; Win64; x64"), 10, null],
    [safari("X11; Linux x86_64"), 0, null],
    [safari("Linux; Android 16"), 5, null],
  ])("%p with %p touch points is %p", (userAgent, maxTouchPoints, device) => {
    expect(deviceOf({ userAgent, maxTouchPoints })).toBe(device);
  });

  test("devices are named as a choice", () => {
    expect(deviceNames(["vision"])).toBe("Vision Pro");
    expect(deviceNames(["iphone", "ipad"])).toBe("iPhone or iPad");
  });
});

describe("what is for a device", () => {
  const all: Device[] = ["iphone", "ipad", "mac", "vision", "watch", "car"];
  // By the device it is shown on: the only ones an item can be for to be shown there.
  test.each<[Device, Device[]]>([
    ["iphone", ["iphone", "watch", "car"]],
    ["ipad", ["ipad"]],
    ["mac", ["mac"]],
    ["vision", ["vision"]],
    ["watch", ["watch"]],
    ["car", ["car"]],
  ])("on %p it is what is for %p", (device, shown) => {
    expect(all.filter((one) => isForDevice({ devices: [one] }, device))).toEqual(shown);
  });

  test("one of its devices is enough, and none means anywhere", () => {
    const on = (devices: Device[] | undefined) =>
      [...all, null].filter((device) => isForDevice({ devices }, device));
    expect(on(["watch", "car"])).toEqual(["iphone", "watch", "car"]);
    expect(on(["mac", "watch"])).toEqual(["iphone", "mac", "watch"]);
    expect(on([])).toEqual([...all, null]);
    expect(on(undefined)).toEqual([...all, null]);
  });
});

describe("cards by device", () => {
  const mixed = card({
    questions: [{ question: "Ship it?" }],
    looseEnds: ["Sign the CLA", "On the iPhone, update", "On your Mac, update", "Turn it"],
    ...on("Turn it", "iphone", "ipad"),
  });
  const phoneOnly = card({ looseEnds: ["On the iPhone, sign in"] });
  const cards = [mixed, phoneOnly];
  const texts = (list: ReadonlyArray<{ items: Array<{ text: string }> }>) =>
    list.map(({ items }) => items.map((item) => item.text));

  test.each<[Device | null, number, number, number]>([
    // What waits here, how many cards that is, and what waits elsewhere.
    ["mac", 3, 1, 3],
    ["iphone", 5, 2, 1],
    ["ipad", 3, 1, 3],
    ["watch", 2, 1, 4],
    [null, 2, 1, 4],
  ])("on %p, %p items on %p cards wait, and %p elsewhere", (device, here, shown, elsewhere) => {
    const split = splitByDevice(cards, device, 1);
    expect(texts(split.here).flat()).toHaveLength(here);
    expect(split.here).toHaveLength(shown);
    expect(split.elsewhere).toBe(elsewhere);
    expect(texts(split.others).flat()).toHaveLength(elsewhere);
  });

  test("what is for the watch and the car is on the iPhone's list, and elsewhere on a Mac", () => {
    const text = "Answer by voice";
    const spoken = card({ looseEnds: [text], ...on(text, "watch", "car") });
    expect(splitByDevice([spoken], "iphone", 1)).toEqual({
      here: [spoken],
      others: [],
      elsewhere: 0,
    });
    expect(splitByDevice([spoken], "mac", 1)).toEqual({
      here: [],
      others: [spoken],
      elsewhere: 1,
    });
  });

  test("a card is shared out between both, and one that isn't stays the same object", () => {
    const { here, others } = splitByDevice(cards, "mac", 1);
    expect(texts(here)).toEqual([["Ship it?", "Sign the CLA", "On your Mac, update"]]);
    expect(here[0]!.elsewhere).toBe(2);
    expect(texts(others)).toEqual([
      ["On the iPhone, update", "Turn it"],
      ["On the iPhone, sign in"],
    ]);
    expect(splitByDevice([phoneOnly], "iphone", 1).here[0]).toBe(phoneOnly);
  });

  test("what is done or put off isn't counted, on this device or on others", () => {
    const done = applyCardAction(phoneOnly, "l0", { kind: "done" })!.card;
    const later = applyCardAction(phoneOnly, "l0", { kind: "later", until: 50 })!.card;
    for (const device of ["mac", "iphone"] as const) {
      for (const settled of [done, later]) {
        expect(splitByDevice([settled], device, 49)).toEqual({
          here: [],
          others: [],
          elsewhere: 0,
        });
      }
    }
    expect(splitByDevice([later], "mac", 50).elsewhere).toBe(1);
  });
});
