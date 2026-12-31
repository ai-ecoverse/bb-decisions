import assert from "node:assert/strict";
import { createElement } from "react";
import { afterEach, describe, it } from "bun:test";
import type { Decisions } from "../lib/decisions-contract.ts";
import { applyCardAction, cardFromInput, type StoredCard } from "../lib/decisions.ts";
import { installReactDom } from "./helpers.ts";

installReactDom();
const { cleanup, fireEvent, waitFor, within } = await import("@testing-library/react");
const { installTestPluginRuntime, renderSlot } = await import("@get-bb/plugin-sdk/testing/app");
installTestPluginRuntime();
const { DecisionInbox, DecisionInboxThreadTab } =
  await import("../components/decisions/decision-inbox.tsx");
const { LinkedText } = await import("../components/decisions/decision-ui.tsx");
const { ThreadDecisionsDetails, ThreadDecisionsSummary, useThreadDecisionsVisible } =
  await import("../components/decisions/thread-decisions.tsx");

const AGENTS = {
  mac: ["Macintosh; Intel Mac OS X 10_15_7", 0],
  iphone: ["iPhone; CPU iPhone OS 26_0 like Mac OS X", 5],
  ipad: ["Macintosh; Intel Mac OS X 10_15_7", 5],
  linux: ["X11; Linux x86_64", 0],
} as const;
const original = {
  userAgent: Object.getOwnPropertyDescriptor(navigator, "userAgent"),
  maxTouchPoints: Object.getOwnPropertyDescriptor(navigator, "maxTouchPoints"),
};
function openOn(device: keyof typeof AGENTS) {
  const [userAgent, maxTouchPoints] = AGENTS[device];
  for (const [name, value] of Object.entries({ userAgent, maxTouchPoints })) {
    Object.defineProperty(navigator, name, { configurable: true, value });
  }
}

afterEach(() => {
  cleanup();
  for (const [name, descriptor] of Object.entries(original)) {
    if (descriptor) Object.defineProperty(navigator, name, descriptor);
    else Reflect.deleteProperty(navigator, name);
  }
});

const SIGN = "Sign the CLA";
const PHONE = "On the iPhone, update to 1.4";
const TURN = "Turn the sheet";
const ALONE = "On the iPhone, sign in";

const ACCESS = "https://appstoreconnect.apple.com/access/users";
const PULL = "https://github.com/ai-ecoverse/bb-decisions/pull/12";
const linkedCard = (now: number) =>
  cardFromInput(
    {
      summary: `Apple refused it, see [the mail](${ACCESS}).`,
      questions: [{ question: `Merge [PR 12](${PULL}) or wait?`, options: ["Merge", "Wait"] }],
      nextSteps: [`Merge [PR 12](${PULL})`],
      looseEnds: [`On your Mac, delete the invitation in [Users and Access](${ACCESS})`],
    },
    now,
  );

/** Two threads' cards behind the RPC, which change as the page acts on them. */
function server(only?: "alone" | "linked") {
  const now = Date.now();
  const cards = new Map<string, StoredCard>([
    [
      "app",
      cardFromInput(
        {
          summary: "The build is out.",
          looseEnds: [SIGN, PHONE, TURN],
          looseEndDevices: [{ item: TURN, devices: ["iphone", "ipad"] }],
        },
        now,
      ),
    ],
    ["alone", cardFromInput({ summary: "Signed out.", looseEnds: [ALONE] }, now)],
  ]);
  if (only === "alone") cards.delete("app");
  if (only === "linked") {
    cards.clear();
    cards.set("app", linkedCard(now));
  }
  const listDecisions = async (): Promise<Decisions> => ({
    failed: [],
    questions: [],
    approvals: [],
    stalled: [],
    unread: [],
    fyi: [],
    snoozed: [],
    cards: [...cards]
      .filter(([, card]) => card.items.some((item) => item.state === "open"))
      .map(([threadId, card]) =>
        Object.assign({ threadId, projectId: "one", projectName: "One" }, card, {
          title: `Thread ${threadId}`,
          at: card.postedAt,
        }),
      ),
    idleMinutes: 30,
    generatedAt: now,
  });
  return {
    listDecisions,
    actOnCard: async (input: { threadId: string; itemId: string; action: "done" | "reopen" }) => {
      const card = cards.get(input.threadId)!;
      cards.set(input.threadId, applyCardAction(card, input.itemId, { kind: input.action })!.card);
      return { ok: true };
    },
    clearCard: async ({ threadId }: { threadId: string }) => {
      cards.delete(threadId);
      return { ok: true };
    },
  };
}

function open(only?: "alone") {
  const slot = renderSlot({ component: DecisionInbox }, { projectId: null }, {
    rpc: server(only),
  } as never);
  return Object.assign(slot, {
    boxes: () =>
      slot
        .queryAllByRole("checkbox")
        .map((box) => box.getAttribute("aria-label")!.replace("Done: ", "")),
    fold: () => slot.queryByRole("button", { name: /on other devices$/, expanded: false }),
    reload: () => slot.behavior.experimental_invalidateRpc(["decisions"], "test-plugin"),
  });
}

/** The number a section's heading has. */
const cardCount = (slot: ReturnType<typeof open>) =>
  slot.container.textContent!.match(/Decision cards\s*(\d+)/)?.[1] ?? null;

describe("the Decisions list on a device", () => {
  it("shows and counts what is for the device, and folds the rest into one line", async () => {
    openOn("mac");
    const slot = open();
    await waitFor(() => assert.deepEqual(slot.boxes(), [SIGN]));
    assert.equal(cardCount(slot), "1");
    assert.equal(slot.fold()!.textContent, "3 on other devices");
    // The line is the last thing on the list.
    assert.ok(slot.container.textContent!.endsWith("3 on other devices"));
    assert.equal(slot.queryByText("Thread alone"), null);

    fireEvent.click(slot.fold()!);
    assert.deepEqual(slot.boxes(), [SIGN, PHONE, TURN, ALONE]);
    assert.equal(cardCount(slot), "1");
    slot.getByText("Thread alone");
    const signs = slot.getAllByText(/^Only on/).map((sign) => sign.textContent);
    assert.deepEqual(signs, ["Only on iPhone", "Only on iPhone or iPad", "Only on iPhone"]);
    fireEvent.click(slot.getByRole("button", { name: "3 on other devices", expanded: true }));
    assert.deepEqual(slot.boxes(), [SIGN]);
  });

  it("shows everything on an iPhone, without the line", async () => {
    openOn("iphone");
    const slot = open();
    await waitFor(() => assert.deepEqual(slot.boxes(), [SIGN, PHONE, TURN, ALONE]));
    assert.equal(cardCount(slot), "2");
    assert.equal(slot.fold(), null);
  });

  it("tells an iPad from the Mac it says it is", async () => {
    openOn("ipad");
    const slot = open();
    await waitFor(() => assert.deepEqual(slot.boxes(), [SIGN, TURN]));
    assert.equal(slot.fold()!.textContent, "2 on other devices");
  });

  it("lists what can be done anywhere on a machine that none of them is for", async () => {
    openOn("linux");
    const slot = open();
    await waitFor(() => assert.deepEqual(slot.boxes(), [SIGN]));
    assert.equal(slot.fold()!.textContent, "3 on other devices");
  });

  it("says that nothing is left here when all that waits is for others", async () => {
    openOn("mac");
    const slot = open("alone");
    await waitFor(() => slot.getByText("Nothing needs you on this device."));
    assert.equal(cardCount(slot), null);
    assert.equal(slot.fold()!.textContent, "1 on other devices");
  });

  it("ticks one off that was done over there", async () => {
    openOn("mac");
    const slot = open();
    await waitFor(() => assert.ok(slot.fold()));
    fireEvent.click(slot.fold()!);
    fireEvent.click(slot.getByRole("checkbox", { name: `Done: ${ALONE}` }));
    await waitFor(() =>
      assert.deepEqual(
        slot.inspection.rpcCalls.find(({ method }) => method === "actOnCard")?.input,
        { threadId: "alone", itemId: "l0", action: "done" },
      ),
    );
    await slot.reload();
    await waitFor(() => slot.getByRole("button", { name: "2 on other devices", expanded: true }));
    assert.deepEqual(slot.boxes(), [SIGN, PHONE, TURN]);
  });

  it("says that clearing a card takes along what waits elsewhere, and offers it only there", async () => {
    openOn("mac");
    const slot = open();
    await waitFor(() => assert.ok(slot.fold()));
    fireEvent.click(slot.fold()!);
    const clear = slot.getAllByRole("button", { name: /^Clear card/ });
    assert.deepEqual(
      clear.map((button) => button.textContent),
      ["Clear card, with 2 on other devices"],
    );
  });
});

describe("a thread's own card", () => {
  const props = { threadId: "app", isExpanded: true, onToggle: () => {} };
  const render = (component: unknown, threadId = "app") =>
    renderSlot(
      { component } as never,
      { ...props, threadId } as never,
      {
        rpc: server(),
      } as never,
    );

  it("shows every item on any device, with a sign for those of only some", async () => {
    openOn("mac");
    const slot = render(ThreadDecisionsDetails);
    await waitFor(() => assert.equal(slot.getAllByRole("checkbox").length, 3));
    const lines = slot.getAllByRole("listitem");
    assert.deepEqual(
      lines.map((line) => within(line).queryByText(/^Only on/)?.textContent ?? null),
      [null, "Only on iPhone", "Only on iPhone or iPad"],
    );
    assert.equal(lines[2]!.querySelectorAll("svg[data-icon]").length >= 2, true);
    slot.getByRole("button", { name: "Clear card" });
  });

  it("counts what is for others apart, and stays while only that is left", async () => {
    openOn("mac");
    const slot = render(ThreadDecisionsSummary);
    await waitFor(() => slot.getByText("1 open · 2 on other devices"));
    cleanup();
    const alone = render(ThreadDecisionsSummary, "alone");
    await waitFor(() => alone.getByText("1 on other devices"));
    cleanup();
    const visible = render(
      ({ threadId }: { threadId: string }) =>
        useThreadDecisionsVisible({ threadId } as never) ? "shown" : "hidden",
      "alone",
    );
    await waitFor(() => visible.getByText("shown"));
  });
});

describe("the links of a card", () => {
  const surfaces = {
    "the homepage's list": [DecisionInbox, { projectId: null }],
    "the list in the side panel": [DecisionInboxThreadTab, { threadId: "app" }],
    "the card above the composer": [
      ThreadDecisionsDetails,
      { threadId: "app", isExpanded: true, onToggle: () => {} },
    ],
  } as const;

  for (const [name, [component, props]] of Object.entries(surfaces)) {
    it(`open in a new tab in ${name}, and answer nothing`, async () => {
      openOn("mac");
      const slot = renderSlot(
        { component } as never,
        props as never,
        {
          rpc: server("linked"),
        } as never,
      );
      await waitFor(() => assert.equal(slot.getAllByRole("link").length, 4));
      const links = slot.getAllByRole("link");
      assert.deepEqual(
        links.map((link) => [link.textContent, link.getAttribute("href")]),
        [
          ["the mail", ACCESS],
          ["PR 12", PULL],
          ["PR 12", PULL],
          ["Users and Access", ACCESS],
        ],
      );
      for (const link of links) {
        assert.equal(link.getAttribute("target"), "_blank");
        assert.equal(link.getAttribute("rel"), "noopener noreferrer");
        fireEvent.click(link);
        fireEvent.keyDown(link, { key: "Enter" });
      }
      const text = slot.container.textContent!;
      for (const words of [
        "Apple refused it, see the mail.",
        "Merge PR 12 or wait?",
        "On your Mac, delete the invitation in Users and AccessOnly on Mac",
      ]) {
        assert.ok(text.includes(words), text);
      }
      slot.getByRole("checkbox", {
        name: "Done: On your Mac, delete the invitation in Users and Access",
      });
      const acted = slot.inspection.rpcCalls.filter(({ method }) => method !== "listDecisions");
      assert.deepEqual(acted, []);
    });
  }

  it("keep a click and a key to themselves, wherever the text stands", () => {
    const heard: string[] = [];
    const Row = () =>
      createElement(
        "div",
        { onClick: () => heard.push("click"), onKeyDown: () => heard.push("key") },
        createElement(LinkedText, {
          text: "🎉 Zoë, read it now",
          links: [{ at: 13, length: 2, url: PULL }],
        }),
      );
    const slot = renderSlot({ component: Row } as never, {} as never);
    const link = slot.getByRole("link", { name: "it" });
    fireEvent.click(link);
    fireEvent.keyDown(link, { key: "Enter" });
    assert.deepEqual(heard, []);
    fireEvent.click(link.parentElement!);
    assert.deepEqual(heard, ["click"]);
    assert.equal(slot.container.textContent, "🎉 Zoë, read it now");
  });
});
