// A recording in a decision card: a play button, how far it is, and how long. Playing it is
// never an answer, and only one plays at a time.
import { useRef, useState, type SyntheticEvent } from "react";
import { Icon as HugeIcon } from "../hugeicon";
import type { CardMedia } from "./card-media";

/** The one that plays, of all cards on the page. */
let playing: HTMLAudioElement | null = null;

function playAlone(audio: HTMLAudioElement) {
  if (playing !== audio) playing?.pause();
  playing = audio;
}

/** Whole seconds as "1:05". */
function clock(seconds: number): string {
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** A length is rounded, and never "0:00". */
const lengthOf = (seconds: number): string => clock(Math.max(1, Math.round(seconds)));

/** What is done to the player is for it only, not for what it stands in. */
const keepToPlayer = (event: SyntheticEvent) => event.stopPropagation();

const ROW = "flex h-12 w-full min-w-0 items-center gap-2.5 px-2.5";

function Name({ label }: { label: string }) {
  return (
    <span className="min-w-0 flex-1 truncate text-[12.5px] leading-4 text-foreground" title={label}>
      {label}
    </span>
  );
}

/** As high as the player, so that what is below stays where it is. */
function Unplayable({
  media,
  label,
  isNamed,
}: {
  media: CardMedia;
  label: string;
  isNamed: boolean;
}) {
  return (
    <div className={ROW}>
      <span className="flex size-8 shrink-0 items-center justify-center text-muted-foreground">
        <HugeIcon name="VolumeOff" aria-hidden className="size-4" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        {isNamed ? <Name label={label} /> : null}
        <span className="text-[11px] text-muted-foreground">Can't be played here</span>
      </span>
      {media.src === null ? null : (
        <a
          href={media.src}
          target="_blank"
          rel="noreferrer"
          aria-label={`Open ${label}`}
          onClick={keepToPlayer}
          onKeyDown={keepToPlayer}
          className="shrink-0 rounded-sm text-[11px] text-muted-foreground underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          Open file
        </a>
      )}
    </div>
  );
}

export function Recording({
  media,
  label,
  isNamed = false,
}: {
  media: CardMedia;
  label: string;
  /** Shows the label. An option has its own words below. */
  isNamed?: boolean;
}) {
  const audio = useRef<HTMLAudioElement>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [at, setAt] = useState(0);
  const [read, setRead] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  // What the browser has read is what it plays; until then it's what the card says.
  const seconds = read ?? media.seconds;
  if (media.src === null || failed) {
    return <Unplayable media={media} label={label} isNamed={isNamed} />;
  }

  const toggle = () => {
    const element = audio.current!;
    if (!element.paused) return element.pause();
    element.play().catch((error: unknown) => {
      // Any other reason, such as a pause right after, leaves it ready to be played.
      if (error instanceof DOMException && error.name === "NotSupportedError") setFailed(true);
    });
  };
  const isStarted = isPlaying || at > 0;
  const total = seconds === null ? null : lengthOf(seconds);
  // Beside the slider there's no room for both, and a wider text would push it.
  const time = !isStarted ? total : isNamed && total ? `${clock(at)} / ${total}` : clock(at);
  const seek = (
    <input
      type="range"
      min={0}
      max={seconds ?? 1}
      step="any"
      value={Math.min(at, seconds ?? 1)}
      disabled={seconds === null}
      aria-label={`Position in ${label}`}
      aria-valuetext={total === null ? clock(at) : `${clock(at)} of ${total}`}
      onChange={(event) => {
        const to = Number(event.target.value);
        audio.current!.currentTime = to;
        setAt(to);
      }}
      onClick={keepToPlayer}
      onKeyDown={keepToPlayer}
      onPointerDown={keepToPlayer}
      style={{ "--at": `${seconds === null ? 0 : Math.min(100, (at / seconds) * 100)}%` } as object}
      className="decision-seek min-w-0 flex-1"
    />
  );
  const length = (
    <span className="shrink-0 text-[11px] leading-4 text-muted-foreground tabular-nums">
      {time}
    </span>
  );
  return (
    <div className={ROW}>
      {/* An agent's recording comes without captions. */}
      {/* oxlint-disable-next-line jsx-a11y/media-has-caption */}
      <audio
        ref={audio}
        src={media.src}
        preload="metadata"
        onDurationChange={({ currentTarget: { duration } }) =>
          setRead(Number.isFinite(duration) && duration > 0 ? duration : null)
        }
        onPlay={(event) => {
          playAlone(event.currentTarget);
          setIsPlaying(true);
        }}
        onPause={() => setIsPlaying(false)}
        onTimeUpdate={(event) => setAt(event.currentTarget.currentTime)}
        onEnded={(event) => {
          setIsPlaying(false);
          // Back to its start in the player too: WebKit tells the time once more after this.
          event.currentTarget.currentTime = 0;
          setAt(0);
        }}
        onError={() => setFailed(true)}
      />
      <button
        type="button"
        aria-label={`${isPlaying ? "Pause" : "Play"} ${label}`}
        onClick={(event) => {
          keepToPlayer(event);
          toggle();
        }}
        onKeyDown={keepToPlayer}
        className="relative flex size-8 shrink-0 items-center justify-center rounded-full border border-border bg-background text-foreground outline-none transition-colors after:absolute after:-inset-1.5 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
      >
        <HugeIcon name={isPlaying ? "Pause" : "Play"} aria-hidden className="size-4" />
      </button>
      {isNamed ? (
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-baseline gap-2">
            <Name label={label} />
            {length}
          </span>
          <span className="flex">{seek}</span>
        </span>
      ) : (
        <>
          {seek}
          {length}
        </>
      )}
    </div>
  );
}
