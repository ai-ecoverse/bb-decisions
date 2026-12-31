// A film or a 3D model in a decision card. Neither moves by itself: a film has the browser's
// own controls, a model turns with the pointer.
import { useEffect, useRef, useState } from "react";
import type { MediaKind } from "../../lib/card-media";
import { Icon } from "./decision-ui";
import { showModel } from "./model-viewer";

export interface CardMedia {
  kind: MediaKind;
  /** Null if the card has nothing at this place. */
  src: string | null;
  /** A film's still, where the plugin serves the film. It can turn out not to be there. */
  still: string | null;
  /** The extension of the file. */
  format: string;
  /** The file's name, for a recording without the ending. */
  name: string;
  /** How long a recording is, if that is known. */
  seconds: number | null;
}

export function Film({ media, label }: { media: CardMedia; label: string }) {
  const [failed, setFailed] = useState(false);
  if (media.src === null || failed) return <FileLink media={media} note="Can't be played here" />;
  return (
    // An agent's short film comes without captions.
    // oxlint-disable-next-line jsx-a11y/media-has-caption
    <video
      src={media.src}
      poster={media.still ?? undefined}
      controls
      playsInline
      preload="metadata"
      aria-label={label}
      onError={() => setFailed(true)}
      className="size-full object-contain"
    />
  );
}

/** A model, drawn only while it's on screen: a page can have few such drawings at a time. */
export function Model({ media, label }: { media: CardMedia; label: string }) {
  const { src, format } = media;
  const stage = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"loading" | "shown" | "failed">("loading");
  const canDraw = src !== null && format !== "usdz" && state !== "failed";
  useEffect(() => {
    const element = stage.current;
    if (element === null || src === null || !canDraw) return;
    let stop: AbortController | null = null;
    const show = async (signal: AbortSignal) => {
      try {
        await showModel(element, { src, format, label, signal });
        if (!signal.aborted) setState("shown");
      } catch {
        if (!signal.aborted) setState("failed");
      }
    };
    const observer = new IntersectionObserver((entries) => {
      const isVisible = entries.at(-1)!.isIntersecting;
      if (isVisible && stop === null) {
        stop = new AbortController();
        void show(stop.signal);
      } else if (!isVisible && stop !== null) {
        stop.abort();
        stop = null;
        setState("loading");
      }
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      stop?.abort();
    };
  }, [src, format, label, canDraw]);
  if (!canDraw) {
    return (
      <FileLink
        media={media}
        note={format === "usdz" ? "Opens as a file" : "Can't be shown here"}
      />
    );
  }
  return (
    <div className="relative size-full">
      <div ref={stage} className="absolute inset-0" />
      <span className="pointer-events-none absolute bottom-1.5 left-2 text-[11px] text-muted-foreground">
        {state === "shown" ? "Drag to turn" : "Loading model…"}
      </span>
    </div>
  );
}

function FileLink({ media, note }: { media: CardMedia; note: string }) {
  const name = <span className="max-w-full truncate text-xs text-foreground">{media.name}</span>;
  const className =
    "flex size-full flex-col items-center justify-center gap-1 px-3 text-center outline-none";
  const icon = <Icon name="File" aria-hidden className="size-5 text-muted-foreground" />;
  const words = <span className="text-[11px] text-muted-foreground">{note}</span>;
  if (media.src === null) return <span className={className}>{words}</span>;
  return (
    <a
      href={media.src}
      target="_blank"
      rel="noreferrer"
      aria-label={`Open ${media.name}`}
      className={`${className} transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset`}
    >
      {icon}
      {name}
      {words}
    </a>
  );
}
