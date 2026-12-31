import assert from "node:assert/strict";
import { createElement } from "react";
import { afterEach, beforeEach, describe, it } from "bun:test";
import { applyCardAction, cardFromInput, storedCardSchema } from "../lib/decisions.ts";
import { installReactDom } from "./helpers.ts";

installReactDom();
const { act, cleanup, fireEvent } = await import("@testing-library/react");
const { installTestPluginRuntime, renderSlot } = await import("@get-bb/plugin-sdk/testing/app");
installTestPluginRuntime();
const { CardItems } = await import("../components/decisions/card-items.tsx");

// jsdom has the elements but plays nothing.
const media = HTMLMediaElement.prototype;
const original = Object.fromEntries(
  ["play", "pause", "paused"].map((name) => [name, Object.getOwnPropertyDescriptor(media, name)!]),
);
const sounding = new Set<HTMLMediaElement>();
beforeEach(() => {
  sounding.clear();
  Object.defineProperties(media, {
    paused: {
      configurable: true,
      get(this: HTMLMediaElement) {
        return !sounding.has(this);
      },
    },
    play: {
      configurable: true,
      async value(this: HTMLMediaElement) {
        sounding.add(this);
        fireEvent.play(this);
      },
    },
    pause: {
      configurable: true,
      value(this: HTMLMediaElement) {
        if (sounding.delete(this)) fireEvent.pause(this);
      },
    },
  });
});
afterEach(() => {
  cleanup();
  Object.defineProperties(media, original);
});

const SOUNDS = ["Two glasses", "Wooden knock", "Soft bell"];
const files = SOUNDS.map((name) => `/x/${name}.wav`);
const lengths = new Map(files.map((file, index) => [file, index + 1.8]));

function open(question: Record<string, unknown>) {
  const card = cardFromInput(
    { summary: "s", questions: [{ question: "Which sound?", ...question }] } as never,
    1,
    new Map(),
    lengths,
  );
  let clicks = 0;
  const slot = renderSlot(
    {
      component: () =>
        createElement(
          "div",
          { onClick: () => (clicks += 1), onKeyDown: () => (clicks += 1) },
          createElement(CardItems, { threadId: "t", items: card.items, postedAt: 1 }),
        ),
    } as never,
    {} as never,
    { rpc: { actOnCard: async () => ({ ok: true }) } } as never,
  );
  const answers = () =>
    slot.inspection.rpcCalls
      .filter(({ method }) => method === "actOnCard")
      .map(({ input }) => (input as { answer: string }).answer);
  return Object.assign(slot, {
    card,
    answers,
    reached: () => clicks,
    sounds: () => [...slot.container.querySelectorAll("audio")],
    button: (name: string) => slot.getByRole("button", { name }),
  });
}

describe("a recording in a decision card", () => {
  it("has its name and length above the options", () => {
    const slot = open({ contextImages: [files[0], "https://example.com/Hum.mp3"] });
    slot.getByText("Two glasses");
    slot.getByText("0:02");
    slot.getByText("Hum");
    const [first, second] = slot.sounds();
    assert.match(first!.src, /decision-image\?threadId=t&itemId=q0&contextIndex=0&v=1$/);
    assert.equal(second!.src, "https://example.com/Hum.mp3");
    const slider = slot.getByRole("slider", { name: "Position in Hum" }) as HTMLInputElement;
    assert.ok(slider.disabled);

    // The browser finds out what the card doesn't know.
    Object.defineProperty(second, "duration", { value: 65.2 });
    fireEvent.durationChange(second!);
    slot.getByText("1:05");
    assert.ok(!slider.disabled);
  });

  it("plays an option without choosing it, one at a time", async () => {
    const slot = open({ options: SOUNDS, images: files });
    const [first, second] = slot.sounds();
    await act(async () => void fireEvent.click(slot.button("Play Two glasses")));
    assert.deepEqual([...sounding], [first]);
    slot.button("Pause Two glasses");
    await act(async () => void fireEvent.click(slot.button("Play Wooden knock")));
    assert.deepEqual([...sounding], [second]);
    slot.button("Play Two glasses");
    fireEvent.keyDown(slot.button("Pause Wooden knock"), { key: "Enter" });
    fireEvent.click(slot.button("Pause Wooden knock"));
    assert.equal(sounding.size, 0);

    const slider = slot.getByRole("slider", { name: "Position in Wooden knock" });
    fireEvent.change(slider, { target: { value: "1.5" } });
    assert.equal(second!.currentTime, 1.5);
    assert.equal(slider.getAttribute("aria-valuetext"), "0:01 of 0:03");
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    fireEvent.click(slider);
    assert.deepEqual(slot.answers(), []);
    assert.equal(slot.reached(), 0);

    await act(async () => void fireEvent.click(slot.button("Choose Soft bell")));
    assert.deepEqual(slot.answers(), ["Soft bell"]);
  });

  it("says so when it can't be played, and can still be chosen", async () => {
    const slot = open({ options: SOUNDS, images: files });
    fireEvent.error(slot.sounds()[2]!);
    slot.getByText("Can't be played here");
    assert.equal(slot.sounds().length, 2);
    slot.getByRole("link", { name: "Open Soft bell" });
    await act(async () => void fireEvent.click(slot.button("Choose Soft bell")));
    assert.deepEqual(slot.answers(), ["Soft bell"]);
  });

  it("goes by the answer alone once it's chosen", () => {
    const { card } = open({ options: SOUNDS, images: files });
    const answered = applyCardAction(card, "q0", { kind: "answer", answer: SOUNDS[0]! })!.card;
    cleanup();
    const slot = renderSlot(
      { component: CardItems } as never,
      { threadId: "t", items: answered.items, postedAt: 1 } as never,
      { rpc: {} } as never,
    );
    slot.getByText("Two glasses");
    assert.equal(slot.container.querySelector("audio, img"), null);
  });

  it("gets its name on a card from before there were recordings", () => {
    const image = "https://example.com/Hum.mp3";
    const read = storedCardSchema.parse({
      version: 1,
      postedAt: 1,
      summary: "s",
      items: [
        {
          id: "q0",
          kind: "question",
          text: "Which?",
          options: ["A", "B"],
          images: [image, "https://example.com/b.png"],
          contextImages: [{ image, size: null }],
          state: "open",
        },
      ],
    });
    const hum = { kind: "recording", name: "Hum", seconds: null } as const;
    assert.deepEqual(read.items[0]!.contextImages, [{ image, size: null, ...hum }]);
    assert.deepEqual(read.items[0]!.recordings, [hum, null]);
  });
});
