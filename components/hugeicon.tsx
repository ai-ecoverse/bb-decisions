import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import {
  AlarmClockIcon,
  AnchorIcon,
  AppleVisionProIcon,
  Archive02Icon,
  ArrowDown01Icon,
  ArrowLeft01Icon,
  ArrowRight01Icon,
  ArrowTurnBackwardIcon,
  ArrowUp01Icon,
  BotIcon,
  Cancel01Icon,
  Car01Icon,
  CircleIcon,
  Clock01Icon,
  Edit02Icon,
  FolderIcon,
  Globe02Icon,
  HierarchyIcon,
  Home01Icon,
  LaptopIcon,
  MoreHorizontalIcon,
  PauseIcon,
  PinIcon,
  PinOffIcon,
  PlayIcon,
  PlusSignIcon,
  Settings01Icon,
  SmartPhone02Icon,
  SmartPhoneLandscapeIcon,
  SmartWatch02Icon,
  Tick02Icon,
  VolumeOffIcon,
} from "@hugeicons/core-free-icons";
import { cn } from "../vendor/ui/src/utils.ts";

const ICON_MAP = {
  AlarmClock: AlarmClockIcon,
  Anchor: AnchorIcon,
  Archive: Archive02Icon,
  ArrowTurnBackward: ArrowTurnBackwardIcon,
  Bot: BotIcon,
  Car: Car01Icon,
  Check: Tick02Icon,
  ChevronDown: ArrowDown01Icon,
  ChevronLeft: ArrowLeft01Icon,
  ChevronRight: ArrowRight01Icon,
  ChevronUp: ArrowUp01Icon,
  Circle: CircleIcon,
  Clock: Clock01Icon,
  Edit: Edit02Icon,
  Folder: FolderIcon,
  Globe: Globe02Icon,
  Hierarchy: HierarchyIcon,
  Home: Home01Icon,
  Laptop: LaptopIcon,
  MoreHorizontal: MoreHorizontalIcon,
  Pin: PinIcon,
  PinOff: PinOffIcon,
  Pause: PauseIcon,
  Phone: SmartPhone02Icon,
  Play: PlayIcon,
  Plus: PlusSignIcon,
  Settings: Settings01Icon,
  // On its side: upright, it is a phone at this size.
  Tablet: SmartPhoneLandscapeIcon,
  VisionPro: AppleVisionProIcon,
  VolumeOff: VolumeOffIcon,
  Watch: SmartWatch02Icon,
  X: Cancel01Icon,
} as const satisfies Record<string, IconSvgElement>;

export type IconName = keyof typeof ICON_MAP;

export function Icon({
  name,
  className,
  "aria-hidden": ariaHidden,
  "aria-label": ariaLabel,
}: {
  name: IconName;
  className?: string;
  "aria-hidden"?: boolean | "true" | "false";
  "aria-label"?: string;
}) {
  return (
    <HugeiconsIcon
      icon={ICON_MAP[name]}
      className={cn(className)}
      aria-hidden={ariaHidden}
      aria-label={ariaLabel}
      // Browsers disagree on a bare svg's role. `img` makes the label the
      // glyph's name everywhere, including inside a row's description.
      role={ariaLabel ? "img" : undefined}
      data-icon={name}
      // The registry kit sizes a menu's glyphs by this attribute, as it does
      // bb's own icons.
      data-icon-root=""
    />
  );
}
