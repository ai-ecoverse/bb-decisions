import * as React from "react";
import { cn } from "./utils.ts";
import "./controls.css";
import { styles } from "./styles.ts";
import { controlRole, type ControlRole } from "./role.ts";
function createInput(profile: string, role: ControlRole | undefined) {
  const Input = React.forwardRef<HTMLInputElement, React.ComponentProps<"input">>(
    ({ className, type, ...props }, ref) => (
      <input
        type={type}
        autoComplete="off"
        data-slot="input"
        data-bb-control={controlRole(role, className)}
        className={cn(styles["input"] + " " + styles["motion"], profile, className)}
        ref={ref}
        {...props}
      />
    ),
  );
  Input.displayName = "Input";
  return Input;
}
export const Input = createInput("", "field");
export const BorderedInput = createInput(styles["bordered"], undefined);
