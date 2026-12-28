// A decision card's questions, next steps and loose ends with their actions.
// Shared by the Decisions list and the context row above a thread's composer.
import { useState, type CSSProperties, type ReactNode } from "react";
import {
  experimental_ImageLightbox as ImageLightbox,
  experimental_useRpcMutation as useRpcMutation,
} from "@get-bb/plugin-sdk/app";
import { Checkbox } from "../../vendor/ui/src/checkbox.tsx";
import { cn } from "../../vendor/ui/src/utils.ts";
import { useMinuteClock } from "../../hooks/use-minute-clock";
import { gtdSidebarRpcContract } from "../../lib/rpc-contract";
import { isPutOff, type CardItem, type ContextImage } from "../../lib/decisions";
import { formatWakeTime } from "../../lib/lifecycle";
import { report } from "./report";
import { ActionButton, Caption, Icon, ReplyBox, Settled } from "./decision-ui";

type CardAction = "answer" | "run" | "notNow" | "handBack" | "done" | "reopen" | "now";

export function CardItems({
  threadId,
  items,
  postedAt,
}: {
  threadId: string;
  items: readonly CardItem[];
  /** When the card was posted: a new card reuses item ids, so image URLs carry it. */
  postedAt: number;
}) {
  const act = useRpcMutation({ contract: gtdSidebarRpcContract, method: "actOnCard" });
  const clear = useRpcMutation({ contract: gtdSidebarRpcContract, method: "clearCard" });
  const run = (item: CardItem, action: CardAction, answer?: string) =>
    void report(
      act.mutate({ threadId, itemId: item.id, action, ...(answer ? { answer } : {}) }),
      "Could not update the card",
    );
  const now = useMinuteClock();
  const later = items.filter((item) => isPutOff(item, now));
  const shown = items.filter((item) => !later.includes(item));
  const questions = shown.filter((item) => item.kind === "question");
  const next = shown.filter((item) => item.kind === "next");
  const loose = shown.filter((item) => item.kind === "loose");
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {questions.map((item) => (
        <CardQuestion
          key={item.id}
          item={item}
          imageSrc={(index) => cardImageSrc(threadId, item, "index", index, postedAt)}
          contextPictures={(item.contextImages ?? []).map(({ size }, index) => ({
            src: cardImageSrc(threadId, item, "contextIndex", index, postedAt),
            size,
          }))}
          pending={act.isPending}
          onAnswer={(answer) => run(item, "answer", answer)}
        />
      ))}
      {next.length > 0 ? (
        <ItemGroup label={next.length === 1 ? "Next step" : "Next steps"}>
          {next.map((item) => (
            <ItemLine
              key={item.id}
              item={item}
              leading={
                <Icon
                  name="CornerDownRight"
                  fallback="ChevronRight"
                  aria-hidden
                  className="size-3.5 text-muted-foreground"
                />
              }
            >
              {item.state === "open" ? (
                <>
                  <ActionButton
                    tone="outline"
                    icon="Play"
                    disabled={act.isPending}
                    onClick={() => run(item, "run")}
                  >
                    Run
                  </ActionButton>
                  <ActionButton
                    icon="X"
                    disabled={act.isPending}
                    onClick={() => run(item, "notNow")}
                  >
                    Dismiss
                  </ActionButton>
                </>
              ) : item.state === "handedBack" ? (
                <Settled>Dismissed</Settled>
              ) : (
                <Settled>Sent</Settled>
              )}
            </ItemLine>
          ))}
        </ItemGroup>
      ) : null}
      {loose.length > 0 ? (
        <ItemGroup label={loose.length === 1 ? "Loose end" : "Loose ends"}>
          {loose.map((item) => (
            <ItemLine
              key={item.id}
              item={item}
              leading={
                <Checkbox
                  aria-label={`Done: ${item.text}`}
                  checked={item.state === "done"}
                  disabled={act.isPending || item.state === "handedBack"}
                  onCheckedChange={(checked) => run(item, checked === true ? "done" : "reopen")}
                  className="size-3.5 [&_svg]:size-3"
                />
              }
            >
              {item.state === "open" ? (
                <ActionButton
                  icon="ArrowTurnBackward"
                  disabled={act.isPending}
                  onClick={() => run(item, "handBack")}
                >
                  Hand back
                </ActionButton>
              ) : item.state === "handedBack" ? (
                <Settled>Handed back</Settled>
              ) : null}
            </ItemLine>
          ))}
        </ItemGroup>
      ) : null}
      {later.length > 0 ? (
        <ItemGroup label="Later">
          {later.map((item) => (
            <ItemLine
              key={item.id}
              item={item}
              leading={<Icon name="Clock" aria-hidden className="size-3.5 text-muted-foreground" />}
            >
              <span className="flex h-6 items-center px-2 text-xs text-muted-foreground">
                {formatWakeTime(item.laterUntil!, new Date(now))}
              </span>
              <ActionButton disabled={act.isPending} onClick={() => run(item, "now")}>
                Now
              </ActionButton>
            </ItemLine>
          ))}
        </ItemGroup>
      ) : null}
      <div className="-ml-2 flex">
        <ActionButton
          tone="danger"
          icon="X"
          disabled={clear.isPending}
          onClick={() => void report(clear.mutate({ threadId }), "Could not clear the card")}
        >
          Clear card
        </ActionButton>
      </div>
    </div>
  );
}

function ItemGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <Caption>{label}</Caption>
      <ul className="flex min-w-0 flex-col">{children}</ul>
    </div>
  );
}

/** One next step or loose end: a leading mark, the text, and its action at the end. */
function ItemLine({
  item,
  leading,
  children,
}: {
  item: CardItem;
  leading: ReactNode;
  children?: ReactNode;
}) {
  const settled = item.state !== "open";
  return (
    <li className="-mx-1.5 flex min-h-8 min-w-0 flex-wrap items-center gap-x-2 rounded-md px-1.5 py-0.5 hover:bg-accent/50">
      <span className="flex size-4 shrink-0 items-center justify-center">{leading}</span>
      <span
        className={cn(
          "min-w-[10rem] flex-1 text-foreground/90",
          settled && "text-muted-foreground line-through decoration-muted-foreground/60",
        )}
      >
        {item.text}
      </span>
      {children ? <span className="ml-auto flex shrink-0">{children}</span> : null}
    </li>
  );
}

function CardQuestion({
  item,
  imageSrc,
  contextPictures,
  pending,
  onAnswer,
}: {
  item: CardItem;
  imageSrc: (index: number) => string | null;
  contextPictures: readonly ContextPicture[];
  pending: boolean;
  onAnswer: (answer: string) => void;
}) {
  const [replying, setReplying] = useState(false);
  if (item.state !== "open") {
    return (
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-muted-foreground">{item.text}</span>
        {item.answer && item.images && item.options?.includes(item.answer) ? (
          <ChosenImage src={imageSrc(item.options.indexOf(item.answer))} label={item.answer} />
        ) : null}
        {item.answer ? (
          <span className="inline-flex items-center gap-1.5 text-foreground/90">
            <Icon name="Check" aria-hidden className="size-3.5 shrink-0 text-success" />
            {item.answer}
          </span>
        ) : null}
      </div>
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <span className="font-medium text-foreground">{item.text}</span>
      {contextPictures.length > 0 ? (
        <ContextPictures question={item.text} pictures={contextPictures} />
      ) : null}
      {item.images && item.options ? (
        <OptionGallery
          options={item.options}
          recommended={item.recommended}
          src={imageSrc}
          pending={pending}
          onAnswer={onAnswer}
        />
      ) : null}
      <div className="flex flex-wrap items-center gap-1.5">
        {(item.images ? [] : (item.options ?? [])).map((option) => (
          <ActionButton
            key={option}
            tone={option === item.recommended ? "primary" : "outline"}
            hint={option === item.recommended ? "Recommended" : undefined}
            disabled={pending}
            onClick={() => onAnswer(option)}
          >
            {option}
          </ActionButton>
        ))}
        <ActionButton aria-expanded={replying} onClick={() => setReplying((open) => !open)}>
          Reply…
        </ActionButton>
      </div>
      {replying ? (
        <ReplyBox
          disabled={pending}
          onCancel={() => setReplying(false)}
          onSend={(text) => {
            setReplying(false);
            onAnswer(text);
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * A card image's source: a URL as given, or the plugin route for a file the card lists, by
 * its `index` in `images` or its `contextIndex` in `contextImages`.
 */
function cardImageSrc(
  threadId: string,
  item: CardItem,
  by: "index" | "contextIndex",
  index: number,
  postedAt: number,
): string | null {
  const ref = by === "index" ? item.images?.[index] : item.contextImages?.[index]?.image;
  if (ref === undefined) return null;
  if (/^https?:\/\//i.test(ref)) return ref;
  const query = new URLSearchParams({
    threadId,
    itemId: item.id,
    [by]: String(index),
    v: String(postedAt),
  });
  return `/api/v1/plugins/decisions/http/decision-image?${query}`;
}

type ContextPicture = { src: string | null; size: ContextImage["size"] };

/** Stands in for a size that isn't known. The picture is fitted in, never cut. */
const UNKNOWN_SIZE = { width: 1200, height: 900 };

/**
 * Pictures of one row get the same height, each in its own shape, and take their place
 * before they load, so the answers below never move. None is higher than 20rem or larger
 * than its file. Of three or more, one left over for the last row stays as small as those
 * above it.
 */
function contextPictureStyle(size: ContextPicture["size"], count: number): CSSProperties {
  const { width, height } = size ?? UNKNOWN_SIZE;
  // Narrower would be a sliver, as with a whole web page.
  const shape = Math.max(width / height, 0.4);
  const leftOver = count > 2 ? ", max(50% - 0.25rem, 21rem)" : "";
  return {
    aspectRatio: shape,
    flex: `${shape} 1 ${shape * 10}rem`,
    maxWidth: `min(${shape * 20}rem, ${width}px${leftOver})`,
  };
}

/** What a question is about, such as the screens to approve. A click shows one full size. */
function ContextPictures({
  question,
  pictures,
}: {
  question: string;
  pictures: readonly ContextPicture[];
}) {
  const [zoomed, setZoomed] = useState<number | null>(null);
  const count = pictures.length;
  const shown = pictures.map((picture, index) => ({
    ...picture,
    title: question,
    alt: count === 1 ? "Picture" : `Picture ${index + 1} of ${count}`,
  }));
  return (
    <>
      <ul className="flex min-w-0 flex-wrap items-start gap-2">
        {shown.map(({ src, size, alt }, index) => (
          <li key={src} className="min-w-0" style={contextPictureStyle(size, count)}>
            <button
              type="button"
              aria-label={`View ${alt.toLowerCase()} full size`}
              onClick={() => setZoomed(index)}
              className="block size-full cursor-zoom-in overflow-hidden rounded-md ring-1 ring-border outline-none transition-shadow hover:ring-foreground/30 focus-visible:ring-2 focus-visible:ring-ring"
            >
              <TileImage src={src} alt={alt} className="aspect-auto h-full" />
            </button>
          </li>
        ))}
      </ul>
      <PictureViewer pictures={shown} zoomed={zoomed} onZoom={setZoomed} />
    </>
  );
}

/**
 * A design question's options as image tiles: click a tile to answer with it,
 * or its zoom button to compare them full size. The grid fills the width it
 * has, so a narrow side panel shows one or two columns.
 */
function OptionGallery({
  options,
  recommended,
  src,
  pending,
  onAnswer,
}: {
  options: readonly string[];
  recommended: string | undefined;
  src: (index: number) => string | null;
  pending: boolean;
  onAnswer: (answer: string) => void;
}) {
  const [zoomed, setZoomed] = useState<number | null>(null);
  return (
    <>
      <ul className="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-2">
        {options.map((option, index) => (
          <li key={option} className="group/tile relative flex min-w-0 flex-col">
            <button
              type="button"
              disabled={pending}
              onClick={() => onAnswer(option)}
              aria-label={`Choose ${option}${option === recommended ? " (recommended)" : ""}`}
              className={cn(
                "flex min-w-0 flex-1 flex-col overflow-hidden rounded-md border bg-card text-left outline-none transition-colors",
                "hover:border-foreground/30 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",
                option === recommended ? "border-foreground/40" : "border-border",
              )}
            >
              <TileImage src={src(index)} alt={option} />
              <span className="flex min-w-0 flex-col px-2 py-1.5 text-[12.5px] leading-4">
                <span className="line-clamp-2 min-w-0 text-foreground">{option}</span>
                {option === recommended ? (
                  <span className="text-[11px] text-muted-foreground">Recommended</span>
                ) : null}
              </span>
            </button>
            <button
              type="button"
              aria-label={`View ${option} full size`}
              onClick={() => setZoomed(index)}
              className={cn(
                "absolute top-1.5 right-1.5 flex size-6 items-center justify-center rounded-md bg-background/80 text-muted-foreground opacity-0 outline-none transition-opacity",
                "group-hover/tile:opacity-100 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring",
              )}
            >
              <Icon name="Maximize" fallback="Search" aria-hidden className="size-3.5" />
            </button>
          </li>
        ))}
      </ul>
      <PictureViewer
        pictures={options.map((option, index) => ({
          src: src(index),
          title: option,
          alt: option,
        }))}
        zoomed={zoomed}
        onZoom={setZoomed}
      />
    </>
  );
}

/** One picture full size, with the others of its question to step through. */
function PictureViewer({
  pictures,
  zoomed,
  onZoom,
}: {
  pictures: ReadonlyArray<{ src: string | null; title: string; alt: string }>;
  /** The picture to show, or null for none. */
  zoomed: number | null;
  onZoom: (index: number | null) => void;
}) {
  const picture = zoomed === null ? undefined : pictures[zoomed];
  if (zoomed === null || picture === undefined) return null;
  return (
    <ImageLightbox
      isOpen
      title={picture.title}
      imageAlt={picture.alt}
      imageSrc={picture.src}
      hasMultipleImages={pictures.length > 1}
      previousDisabled={zoomed === 0}
      nextDisabled={zoomed === pictures.length - 1}
      navigationStatus={`${zoomed + 1} of ${pictures.length}`}
      onPrevious={() => onZoom(Math.max(0, zoomed - 1))}
      onNext={() => onZoom(Math.min(pictures.length - 1, zoomed + 1))}
      onClose={() => onZoom(null)}
    />
  );
}

function TileImage({
  src,
  alt,
  className,
}: {
  src: string | null;
  alt: string;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  return (
    <span
      className={cn(
        "flex aspect-[4/3] w-full items-center justify-center overflow-hidden bg-muted/40",
        className,
      )}
    >
      {src === null || failed ? (
        <span className="text-[11px] text-muted-foreground">Image unavailable</span>
      ) : (
        <img
          src={src}
          alt={alt}
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setFailed(true)}
          className="size-full object-contain"
        />
      )}
    </span>
  );
}

function ChosenImage({ src, label }: { src: string | null; label: string }) {
  if (src === null) return null;
  return (
    <span className="mt-1 flex w-40 overflow-hidden rounded-md border border-border bg-muted/40">
      <img src={src} alt={label} loading="lazy" className="aspect-[4/3] w-full object-contain" />
    </span>
  );
}
