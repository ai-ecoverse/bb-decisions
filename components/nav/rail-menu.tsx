import { useRef, type ComponentProps, type ReactNode } from "react";
import {
  DropdownMenuContent,
  DropdownMenuPortal,
  DropdownMenuSubContent,
} from "../../vendor/ui/src/dropdown-menu.tsx";
import { useIsCompactViewport } from "../../vendor/ui/src/hooks/use-compact-viewport.tsx";
import { OverlayScrollbar } from "../inbox/overlay-scrollbar";

function MenuRows({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  // The compact kit already scrolls its sheet and spaces the buttons.
  if (useIsCompactViewport()) return children;
  return (
    <div className="relative">
      <div ref={ref} className="gtd-menu-scroll">
        <div>{children}</div>
      </div>
      <OverlayScrollbar scrollRef={ref} />
    </div>
  );
}

export function RailMenuContent({
  children,
  ...props
}: ComponentProps<typeof DropdownMenuContent>) {
  return (
    <DropdownMenuContent collisionPadding={4} {...props}>
      <MenuRows>{children}</MenuRows>
    </DropdownMenuContent>
  );
}

// A scrolling ancestor would clip nested choices. Position each menu in its own portal.
export function RailSubContent({ children }: { children: ReactNode }) {
  return (
    <DropdownMenuPortal>
      <DropdownMenuSubContent collisionPadding={4}>
        <MenuRows>{children}</MenuRows>
      </DropdownMenuSubContent>
    </DropdownMenuPortal>
  );
}
