// What a question about learned rules suggests: which rules are new, which change and which
// go, and the whole new text, to read before all agents do.
import { useId, useState, type ReactNode } from "react";
import type { LearnedChange } from "../../lib/decisions";
import { ActionButton, Caption } from "./decision-ui";

function Rules({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <Caption>{label}</Caption>
      <ul className="flex min-w-0 list-disc flex-col gap-1 pl-4 marker:text-muted-foreground">
        {children}
      </ul>
    </div>
  );
}

export function LearnedRules({ change }: { change: LearnedChange }) {
  const { why, added, changed, dropped, text } = change;
  const [isOpen, setOpen] = useState(false);
  const textId = useId();
  return (
    <div className="flex min-w-0 flex-col gap-2 text-foreground/90 [overflow-wrap:anywhere]">
      {why ? <p className="max-w-prose whitespace-pre-line">{why}</p> : null}
      {added.length > 0 ? (
        <Rules label="Added">
          {added.map((rule) => (
            <li key={rule}>{rule}</li>
          ))}
        </Rules>
      ) : null}
      {changed.length > 0 ? (
        <Rules label="Changed">
          {changed.map(({ from, to }) => (
            <li key={to}>
              {to}
              <span className="block text-muted-foreground">Before: {from}</span>
            </li>
          ))}
        </Rules>
      ) : null}
      {dropped.length > 0 ? (
        <Rules label="Dropped">
          {dropped.map((rule) => (
            <li key={rule} className="text-muted-foreground">
              {rule}
            </li>
          ))}
        </Rules>
      ) : null}
      <div className="flex min-w-0 flex-col items-start gap-1">
        <ActionButton
          icon={isOpen ? "ChevronDown" : "ChevronRight"}
          className="-ml-2"
          aria-expanded={isOpen}
          aria-controls={isOpen ? textId : undefined}
          onClick={() => setOpen((open) => !open)}
        >
          {isOpen ? "Hide the whole new text" : "Read the whole new text"}
        </ActionButton>
        {isOpen ? (
          <pre
            id={textId}
            className="w-full rounded-md bg-muted/40 px-3 py-2 font-sans whitespace-pre-wrap ring-1 ring-border [overflow-wrap:anywhere]"
          >
            {text}
          </pre>
        ) : null}
      </div>
    </div>
  );
}
