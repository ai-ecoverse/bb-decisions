// Daily median time to resolution over the last 14 days, on one log scale
// for every project (0.1 h to 100 h), so rows compare at a glance. The line
// turns yellow above the 1 h guide and red above the 24 h guide.
import { memo, useId } from "react";

const WIDTH = 56;
const HEIGHT = 14;
const MIN_LOG = -1; // 0.1 h
const MAX_LOG = 2; // 100 h
const SLOW_HOURS = 1;
const STALLED_HOURS = 24;
const MUTED = "currentColor";
/** The sidebar's CI-pending yellow (lib/pr-status.ts): warning-text at hue 102. */
const SLOW = "oklch(from var(--warning-text) l c 102)";
const STALLED = "var(--destructive-text)";

function toneFor(hours: number): string {
  return hours > STALLED_HOURS ? STALLED : hours > SLOW_HOURS ? SLOW : MUTED;
}

function y(hours: number): number {
  const log = Math.log10(Math.min(100, Math.max(0.1, hours)));
  return HEIGHT - 1 - ((log - MIN_LOG) / (MAX_LOG - MIN_LOG)) * (HEIGHT - 2);
}

export const MttrSparkline = memo(function MttrSparkline({
  series,
}: {
  series: ReadonlyArray<number | null>;
}) {
  const gradientId = `gtd-mttr-${useId().replace(/:/g, "")}`;
  const stalledAt = (y(STALLED_HOURS) / HEIGHT).toFixed(3);
  const slowAt = (y(SLOW_HOURS) / HEIGHT).toFixed(3);
  const step = series.length > 1 ? (WIDTH - 2) / (series.length - 1) : 0;
  let path = "";
  let pen = false;
  series.forEach((hours, index) => {
    if (hours === null) {
      pen = false;
      return;
    }
    path += `${pen ? "L" : "M"}${(1 + index * step).toFixed(1)} ${y(hours).toFixed(1)}`;
    pen = true;
  });
  let lastIndex = -1;
  series.forEach((hours, index) => {
    if (hours !== null) lastIndex = index;
  });
  const last = lastIndex === -1 ? null : series[lastIndex]!;
  const label =
    last === null
      ? "No resolutions in 14 days"
      : `Median time to resolution: ${formatHours(last)} on the last active day`;
  return (
    <svg
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      width={WIDTH}
      height={HEIGHT}
      className="shrink-0 overflow-visible text-muted-foreground"
      aria-label={label}
    >
      <title>{label}</title>
      <defs>
        <linearGradient
          id={gradientId}
          gradientUnits="userSpaceOnUse"
          x1={0}
          x2={0}
          y1={0}
          y2={HEIGHT}
        >
          <stop offset={0} style={{ stopColor: STALLED }} />
          <stop offset={stalledAt} style={{ stopColor: STALLED }} />
          <stop offset={stalledAt} style={{ stopColor: SLOW }} />
          <stop offset={slowAt} style={{ stopColor: SLOW }} />
          <stop offset={slowAt} style={{ stopColor: MUTED }} />
          <stop offset={1} style={{ stopColor: MUTED }} />
        </linearGradient>
      </defs>
      <line x1={0} x2={WIDTH} y1={y(1)} y2={y(1)} className="stroke-border" strokeWidth={1} />
      <line
        x1={0}
        x2={WIDTH}
        y1={y(24)}
        y2={y(24)}
        className="stroke-border"
        strokeWidth={1}
        strokeDasharray="1 2"
      />
      <path
        d={path}
        fill="none"
        stroke={`url(#${gradientId})`}
        strokeWidth={1.2}
        strokeLinejoin="round"
      />
      {/* An isolated day is only a move command in the path. Mark it without
          drawing a line across days when nothing resolved. */}
      {series.map((hours, index) => {
        const latest = index === lastIndex;
        if (hours === null) return null;
        if (!latest && (series[index - 1] != null || series[index + 1] != null)) return null;
        const x = 1 + index * step;
        return (
          <circle
            key={x}
            cx={x}
            cy={y(hours)}
            r={latest ? 1.5 : 1}
            style={{ fill: latest && hours <= SLOW_HOURS ? "var(--foreground)" : toneFor(hours) }}
          />
        );
      })}
    </svg>
  );
});

export function formatHours(hours: number): string {
  if (hours < 1) return `${Math.round(hours * 60)}m`;
  if (hours < 48) return `${Math.round(hours * 10) / 10}h`;
  return `${Math.round(hours / 24)}d`;
}
