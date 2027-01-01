import assert from "node:assert/strict";
import { createElement } from "react";
import { afterEach, describe, it } from "bun:test";
import { withLearnedQuestion } from "../lib/decisions.ts";
import { changesBetween } from "../lib/learned-rules.ts";
import { installReactDom } from "./helpers.ts";

installReactDom();
const { cleanup, fireEvent, waitFor } = await import("@testing-library/react");
const { installTestPluginRuntime, renderSlot } = await import("@get-bb/plugin-sdk/testing/app");
installTestPluginRuntime();
const { CardItems } = await import("../components/decisions/card-items.tsx");
const { TooltipProvider } = await import("../vendor/ui/src/tooltip.tsx");
afterEach(cleanup);

const FROM = "- Ask before renaming a public command.\n- Keep the old colour.";
const TEXT = `## Learned from decisions

- Ask before renaming a public command or option.
- Name the port in the question.`;

function open() {
  const card = withLearnedQuestion(
    null,
    {
      text: "Use these learned rules for all agents?",
      options: ["Use it", "Leave it as it is"],
      recommended: "Use it",
      learned: {
        id: "x",
        why: "Four made-up decisions.",
        ...changesBetween(FROM, TEXT),
        text: TEXT,
      },
    },
    { summary: "s", postedAt: 1 },
  );
  return renderSlot(
    {
      component: () =>
        createElement(
          TooltipProvider,
          null,
          createElement(CardItems, { threadId: "t", items: card.items, postedAt: 1 }),
        ),
    } as never,
    {} as never,
    { rpc: { actOnCard: async () => ({ ok: true }) } } as never,
  );
}

describe("a question about learned rules", () => {
  it("shows what is added, changed and dropped, and why", () => {
    const slot = open();
    slot.getByText("Four made-up decisions.");
    const listed = (label: string) =>
      slot.getByText(label).parentElement!.querySelector("ul")!.textContent;
    assert.equal(listed("Added"), "Name the port in the question.");
    assert.equal(
      listed("Changed"),
      "Ask before renaming a public command or option.Before: Ask before renaming a public command.",
    );
    assert.equal(listed("Dropped"), "Keep the old colour.");
  });

  it("unfolds the whole new text in place, exactly as it's written", () => {
    const slot = open();
    assert.equal(slot.container.querySelector("pre"), null);
    const button = slot.getByRole("button", { name: "Read the whole new text" });
    assert.equal(button.getAttribute("aria-expanded"), "false");
    fireEvent.click(button);
    assert.equal(slot.container.querySelector("pre")!.textContent, TEXT);
    fireEvent.click(slot.getByRole("button", { name: "Hide the whole new text" }));
    assert.equal(slot.container.querySelector("pre"), null);
  });

  it("is answered like any other", async () => {
    const slot = open();
    fireEvent.click(slot.getByRole("button", { name: "Use it" }));
    const answer = { threadId: "t", itemId: "learned:x", action: "answer", answer: "Use it" };
    await waitFor(() => {
      const call = slot.inspection.rpcCalls.find(({ method }) => method === "actOnCard");
      assert.deepEqual(call?.input, answer);
    });
  });
});
