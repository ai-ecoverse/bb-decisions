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
import { extensionOf, fileNameOf, mediaKindOf } from "../../lib/card-media";
import { isPutOff, type CardItem, type ContextImage } from "../../lib/decisions";
import { formatWakeTime } from "../../lib/lifecycle";
import { Film, Model, type CardMedia } from "./card-media";
import { Recording } from "./card-recording";
import { LearnedRules } from "./learned-rules";
import { report } from "./report";
import {
  ActionButton,
  Caption,
  DeviceSigns,
  Icon,
  LinkedText,
  ReplyBox,
  Settled,
} from "./decision-ui";

type CardAction = "answer" | "run" | "notNow" | "handBack" | "done" | "reopen" | "now";

export function CardItems({
  threadId,
  items,
  postedAt,
  elsewhere = 0,
  isPart = false,
}: {
  threadId: string;
  items: readonly CardItem[];
  /** When the card was posted: a new card reuses item ids, so image URLs carry it. */
  postedAt: number;
  /** How many more of the card wait on other devices. Clearing takes them along, so it says so. */
  elsewhere?: number;
  /** Only what is for other devices, which leaves clearing the card to the rest of it. */
  isPart?: boolean;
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
          optionMedia={(index) => cardMedia(threadId, item, "index", index, postedAt)}
          contextPictures={(item.contextImages ?? []).map(({ size }, index) =>
            Object.assign(cardMedia(threadId, item, "contextIndex", index, postedAt), { size }),
          )}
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
      {isPart ? null : (
        <div className="-ml-2 flex">
          <ActionButton
            tone="danger"
            icon="X"
            disabled={clear.isPending}
            onClick={() => void report(clear.mutate({ threadId }), "Could not clear the card")}
          >
            {elsewhere > 0 ? `Clear card, with ${elsewhere} on other devices` : "Clear card"}
          </ActionButton>
        </div>
      )}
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
          settled &&
            "text-muted-foreground line-through decoration-muted-foreground/60 [&_a]:text-inherit",
        )}
      >
        <LinkedText
          text={item.text}
          links={item.links}
          signs={item.devices?.length ? <DeviceSigns devices={item.devices} /> : null}
        />
      </span>
      {children ? <span className="ml-auto flex shrink-0">{children}</span> : null}
    </li>
  );
}

function CardQuestion({
  item,
  optionMedia,
  contextPictures,
  pending,
  onAnswer,
}: {
  item: CardItem;
  optionMedia: (index: number) => CardMedia;
  contextPictures: readonly ContextPicture[];
  pending: boolean;
  onAnswer: (answer: string) => void;
}) {
  const [replying, setReplying] = useState(false);
  if (item.state !== "open") {
    return (
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-muted-foreground [&_a]:text-inherit">
          <LinkedText text={item.text} links={item.links} />
        </span>
        {item.answer && item.images && item.options?.includes(item.answer) ? (
          <ChosenImage media={optionMedia(item.options.indexOf(item.answer))} label={item.answer} />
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
      <span className="font-medium text-foreground">
        <LinkedText text={item.text} links={item.links} />
      </span>
      {item.learned ? <LearnedRules change={item.learned} /> : null}
      {contextPictures.length > 0 ? (
        <ContextPictures question={item.text} pictures={contextPictures} />
      ) : null}
      {item.images && item.options ? (
        <OptionGallery
          options={item.options}
          recommended={item.recommended}
          media={optionMedia}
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
 * What a card shows at a place, and its source: a URL as given, or the plugin route for a
 * file the card lists, by its `index` in `images` or its `contextIndex` in `contextImages`.
 */
function cardMedia(
  threadId: string,
  item: CardItem,
  by: "index" | "contextIndex",
  index: number,
  postedAt: number,
): CardMedia {
  const ref = by === "index" ? item.images?.[index] : item.contextImages?.[index]?.image;
  if (ref === undefined) {
    return { kind: "image", src: null, still: null, format: "", name: "", seconds: null };
  }
  const kind = mediaKindOf(ref);
  const recording = by === "index" ? item.recordings?.[index] : item.contextImages?.[index];
  const about = {
    kind,
    format: extensionOf(ref),
    name: recording?.name ?? fileNameOf(ref),
    seconds: recording?.seconds ?? null,
  };
  if (/^https?:\/\//i.test(ref)) return { ...about, src: ref, still: null };
  const query = new URLSearchParams({
    threadId,
    itemId: item.id,
    [by]: String(index),
    v: String(postedAt),
  });
  const src = `/api/v1/plugins/decisions/http/decision-image?${query}`;
  return { ...about, src, still: kind === "film" ? `${src}&still=1` : null };
}

type ContextPicture = CardMedia & { size: ContextImage["size"] };

/** Stands in for a size that isn't known. The picture is fitted in, never cut. */
const UNKNOWN_SIZE = { width: 1200, height: 900 };
/** A film's controls need this much, however small the film. */
const MIN_FILM_WIDTH = 320;

/**
 * Pictures of one row get the same height, each in its own shape, and take their place
 * before they load, so the answers below never move. None is higher than 20rem or larger
 * than its file. Of three or more, one left over for the last row stays as small as those
 * above it. A recording has no shape, and gets a row to itself.
 */
function contextPictureStyle({ kind, size }: ContextPicture, count: number): CSSProperties {
  if (kind === "recording") return { flex: "1 0 100%" };
  const { width, height } = size ?? UNKNOWN_SIZE;
  const most = kind === "film" ? Math.max(width, MIN_FILM_WIDTH) : width;
  // Narrower would be a sliver, as with a whole web page.
  const shape = Math.max(width / height, 0.4);
  const leftOver = count > 2 ? ", max(50% - 0.25rem, 21rem)" : "";
  return {
    aspectRatio: shape,
    flex: `${shape} 1 ${shape * 10}rem`,
    maxWidth: `min(${shape * 20}rem, ${most}px${leftOver})`,
  };
}

const KIND_NAMES = {
  image: "Picture",
  film: "Film",
  model: "3D model",
  recording: "Recording",
} as const;

/** What a question is about, such as the screens to approve. A click shows a picture full size. */
function ContextPictures({
  question,
  pictures,
}: {
  question: string;
  pictures: readonly ContextPicture[];
}) {
  const [zoomed, setZoomed] = useState<number | null>(null);
  const count = pictures.length;
  const shapes = pictures.filter(({ kind }) => kind !== "recording").length;
  const shown = pictures.map((picture, index) => ({
    ...picture,
    title: question,
    alt:
      count === 1
        ? KIND_NAMES[picture.kind]
        : `${KIND_NAMES[picture.kind]} ${index + 1} of ${count}`,
  }));
  return (
    <>
      <ul className="flex min-w-0 flex-wrap items-start gap-2">
        {shown.map((picture, index) => (
          <li key={picture.src} className="min-w-0" style={contextPictureStyle(picture, shapes)}>
            {picture.kind === "image" ? (
              <button
                type="button"
                aria-label={`View ${picture.alt.toLowerCase()} full size`}
                onClick={() => setZoomed(index)}
                className="block size-full cursor-zoom-in overflow-hidden rounded-md ring-1 ring-border outline-none transition-shadow hover:ring-foreground/30 focus-visible:ring-2 focus-visible:ring-ring"
              >
                <TileImage src={picture.src} alt={picture.alt} className="aspect-auto h-full" />
              </button>
            ) : picture.kind === "recording" ? (
              <div className="max-w-md rounded-md bg-muted/40 ring-1 ring-border">
                <Recording key={picture.src} media={picture} label={picture.name} isNamed />
              </div>
            ) : (
              <div className="size-full overflow-hidden rounded-md bg-muted/40 ring-1 ring-border">
                <FilmOrModel media={picture} label={picture.alt} />
              </div>
            )}
          </li>
        ))}
      </ul>
      <PictureViewer pictures={shown} zoomed={zoomed} onZoom={setZoomed} />
    </>
  );
}

function FilmOrModel({ media, label }: { media: CardMedia; label: string }) {
  // By its source, so that a corrected file gets a new try after one that failed.
  return media.kind === "film" ? (
    <Film key={media.src} media={media} label={label} />
  ) : (
    <Model key={media.src} media={media} label={label} />
  );
}

/**
 * A design question's options as image tiles: click a tile to answer with it,
 * or its zoom button to compare them full size. A film, a model or a recording
 * takes clicks itself, so there the name below answers. The grid fills the width it has, so
 * a narrow side panel shows one or two columns.
 */
function OptionGallery({
  options,
  recommended,
  media,
  pending,
  onAnswer,
}: {
  options: readonly string[];
  recommended: string | undefined;
  media: (index: number) => CardMedia;
  pending: boolean;
  onAnswer: (answer: string) => void;
}) {
  const [zoomed, setZoomed] = useState<number | null>(null);
  const tiles = options.map((option, index) => ({ ...media(index), title: option, alt: option }));
  return (
    <>
      <ul
        className={cn(
          "grid min-w-0 gap-2",
          tiles.every(({ kind }) => kind === "image")
            ? "grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))]"
            : "grid-cols-[repeat(auto-fill,minmax(14rem,1fr))]",
        )}
      >
        {tiles.map((tile, index) => {
          const option = tile.title;
          const choose = {
            type: "button",
            disabled: pending,
            onClick: () => onAnswer(option),
            "aria-label": `Choose ${option}${option === recommended ? " (recommended)" : ""}`,
          } as const;
          const border = option === recommended ? "border-foreground/40" : "border-border";
          const name = (
            <span className="flex min-w-0 flex-col px-2 py-1.5 text-[12.5px] leading-4">
              <span className="line-clamp-2 min-w-0 text-foreground">{option}</span>
              {option === recommended ? (
                <span className="text-[11px] text-muted-foreground">Recommended</span>
              ) : null}
            </span>
          );
          if (tile.kind !== "image") {
            return (
              <li
                key={option}
                className={cn(
                  "flex min-w-0 flex-col overflow-hidden rounded-md border bg-card",
                  border,
                )}
              >
                {tile.kind === "recording" ? (
                  <div className="bg-muted/40">
                    <Recording key={tile.src} media={tile} label={option} />
                  </div>
                ) : (
                  <div className="aspect-[4/3] w-full bg-muted/40">
                    <FilmOrModel media={tile} label={option} />
                  </div>
                )}
                <button
                  {...choose}
                  className="flex-1 border-t border-border text-left outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:opacity-60"
                >
                  {name}
                </button>
              </li>
            );
          }
          return (
            <li key={option} className="group/tile relative flex min-w-0 flex-col">
              <button
                {...choose}
                className={cn(
                  "flex min-w-0 flex-1 flex-col overflow-hidden rounded-md border bg-card text-left outline-none transition-colors",
                  "hover:border-foreground/30 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",
                  border,
                )}
              >
                <TileImage src={tile.src} alt={option} />
                {name}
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
          );
        })}
      </ul>
      <PictureViewer pictures={tiles} zoomed={zoomed} onZoom={setZoomed} />
    </>
  );
}

/** One picture full size, with the others of its question to step through. Anything else is left out. */
function PictureViewer({
  pictures,
  zoomed,
  onZoom,
}: {
  pictures: ReadonlyArray<CardMedia & { title: string; alt: string }>;
  /** The picture to show, or null for none. */
  zoomed: number | null;
  onZoom: (index: number | null) => void;
}) {
  const picture = zoomed === null ? undefined : pictures[zoomed];
  if (zoomed === null || picture === undefined) return null;
  const stops = pictures.flatMap(({ kind }, index) => (kind === "image" ? [index] : []));
  const at = stops.indexOf(zoomed);
  return (
    <ImageLightbox
      isOpen
      title={picture.title}
      imageAlt={picture.alt}
      imageSrc={picture.src}
      hasMultipleImages={stops.length > 1}
      previousDisabled={at === 0}
      nextDisabled={at === stops.length - 1}
      navigationStatus={`${at + 1} of ${stops.length}`}
      onPrevious={() => onZoom(stops[at - 1] ?? zoomed)}
      onNext={() => onZoom(stops[at + 1] ?? zoomed)}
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

/** The image that was chosen, or the still of a film. A model and a recording have none. */
function ChosenImage({ media, label }: { media: CardMedia; label: string }) {
  const [failed, setFailed] = useState(false);
  const src = media.kind === "image" ? media.src : media.still;
  if (src === null || (failed && media.kind !== "image")) return null;
  return (
    <span className="mt-1 flex w-40 overflow-hidden rounded-md border border-border bg-muted/40">
      <img
        src={src}
        alt={label}
        loading="lazy"
        onError={() => setFailed(true)}
        className="aspect-[4/3] w-full object-contain"
      />
    </span>
  );
}
