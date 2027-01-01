// The Decisions surfaces' controls: bb's own buttons, fields and icons at the
// density of a list row. One primary fill per choice, quiet ghosts for the
// rest, and icon-only actions named by a tooltip.
import { useCallback, useState, type ReactNode, type SyntheticEvent } from "react";
import { experimental_Icon as Icon } from "@get-bb/plugin-sdk/app";
import { Button } from "../../vendor/ui/src/button.tsx";
import { Input } from "../../vendor/ui/src/input.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../vendor/ui/src/tooltip.tsx";
import { cn } from "../../vendor/ui/src/utils.ts";
import { deviceNames, type Device } from "../../lib/devices";
import { textParts, type TextLink } from "../../lib/links";
import { Icon as HugeIcon, type IconName } from "../hugeicon";

export { Icon };

/**
 * `primary` is the one choice the row suggests; `outline` an equal
 * alternative; `quiet` a secondary step; `danger` a quiet step that discards.
 */
export type ActionTone = "primary" | "outline" | "quiet" | "danger";

const TONE = {
  primary: { variant: "default", tone: undefined },
  outline: { variant: "outline", tone: undefined },
  quiet: { variant: "ghost", tone: "muted" },
  danger: { variant: "ghost", tone: "danger" },
} as const;

export function ActionButton({
  tone = "quiet",
  icon,
  hint,
  children,
  className,
  ...props
}: {
  tone?: ActionTone;
  /** A bb icon name drawn before the label. */
  icon?: string;
  /** Tooltip, such as an option's description. */
  hint?: string | undefined;
  children: ReactNode;
  className?: string;
  onClick?: () => void;
  disabled?: boolean;
  type?: "button" | "submit";
  "aria-pressed"?: boolean;
  "aria-expanded"?: boolean;
  "aria-controls"?: string | undefined;
}) {
  const { variant, tone: buttonTone } = TONE[tone];
  const button = (
    <Button
      type="button"
      variant={variant}
      tone={buttonTone}
      size="xs"
      className={cn("max-w-full px-2", tone === "quiet" && "font-normal", className)}
      {...props}
    >
      {icon ? <Icon name={icon} fallback="Circle" aria-hidden className="size-3.5" /> : null}
      <span className="truncate">{children}</span>
    </Button>
  );
  if (!hint) return button;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent>{hint}</TooltipContent>
    </Tooltip>
  );
}

/** An icon-only row action; the label is its tooltip and accessible name. */
export function IconAction({
  icon,
  glyph,
  label,
  onClick,
  disabled,
  tone = "muted",
}: {
  /** A bb icon name; ignored when `glyph` is given. */
  icon?: string;
  /** A glyph of the plugin's own, such as the sidebar's Snooze clock. */
  glyph?: ReactNode;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  tone?: "muted" | "danger";
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          tone={tone}
          size="icon-xs"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
        >
          {glyph ?? (
            <Icon name={icon ?? "Circle"} fallback="Circle" aria-hidden className="size-3.5" />
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/** A free-text answer: bb's field with Send, Escape to back out. */
export function ReplyBox({
  onSend,
  onCancel,
  disabled,
  placeholder = "Reply",
}: {
  onSend: (text: string) => void;
  onCancel: () => void;
  disabled?: boolean;
  placeholder?: string;
}) {
  const [text, setText] = useState("");
  // Opened by a click on Reply…, so the field takes focus as it appears.
  const focusOnMount = useCallback((node: HTMLInputElement | null) => node?.focus(), []);
  const trimmed = text.trim();
  return (
    <form
      className="flex w-full max-w-[36rem] min-w-0 items-center gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (trimmed) onSend(trimmed);
      }}
    >
      <Input
        ref={focusOnMount}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onCancel();
          }
        }}
        aria-label={placeholder}
        placeholder={placeholder}
        className="h-7 min-w-0 flex-1 px-2 text-[13px]"
      />
      <ActionButton type="submit" tone="primary" disabled={disabled || trimmed === ""}>
        Send
      </ActionButton>
    </form>
  );
}

/** A small caption over a group of card items. */
export function Caption({ children }: { children: ReactNode }) {
  return <span className="text-xs text-muted-foreground">{children}</span>;
}

const DEVICE_ICONS: Readonly<Record<Device, IconName>> = {
  iphone: "Phone",
  ipad: "Tablet",
  mac: "Laptop",
  vision: "VisionPro",
  watch: "Watch",
  car: "Car",
};

/** Small signs after an item's words, for the devices it can be done on. */
export function DeviceSigns({ devices }: { devices: readonly Device[] }) {
  const label = `Only on ${deviceNames(devices)}`;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="relative ml-1.5 inline-flex gap-0.5 align-[-0.2em] text-muted-foreground">
          <span className="sr-only">{label}</span>
          {devices.map((device) => (
            <HugeIcon key={device} name={DEVICE_ICONS[device]} aria-hidden className="size-3.5" />
          ))}
        </span>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/** A click or a key on a link is for the link only, not for what it stands in. */
const keepToLink = (event: SyntheticEvent) => event.stopPropagation();

function TextPart({ url, children }: { url?: string | undefined; children: ReactNode }) {
  if (url === undefined) return children;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      title={url}
      onClick={keepToLink}
      onKeyDown={keepToLink}
      className="rounded-sm text-foreground underline underline-offset-2 outline-none [overflow-wrap:anywhere] hover:decoration-2 focus-visible:ring-2 focus-visible:ring-ring"
    >
      {children}
    </a>
  );
}

/**
 * A text of a card, whose links open in a new tab. With `signs` after it, those never go to
 * a line without a word: the last one, or the end of a long address, stays with them.
 */
export function LinkedText({
  text,
  links,
  signs,
}: {
  text: string;
  links?: readonly TextLink[] | undefined;
  signs?: ReactNode;
}) {
  const parts = textParts(text, links);
  const last = signs ? parts.pop() : undefined;
  const lastWord = last ? last.words.search(/\S{1,16}$/u) : 0;
  return (
    <>
      {parts.map(({ at, words, url }) => (
        <TextPart key={at} url={url}>
          {words}
        </TextPart>
      ))}
      {last ? (
        <span className="whitespace-nowrap">
          <TextPart url={last.url}>
            <span className="whitespace-normal">{last.words.slice(0, lastWord)}</span>
            {last.words.slice(lastWord)}
          </TextPart>
          {signs}
        </span>
      ) : null}
    </>
  );
}

/** A trailing state where an action was, such as "Sent". */
export function Settled({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex h-6 shrink-0 items-center gap-1 px-2 text-xs text-muted-foreground">
      <Icon name="Check" aria-hidden className="size-3.5 text-success" />
      {children}
    </span>
  );
}
