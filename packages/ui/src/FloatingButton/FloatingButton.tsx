import type { ReactNode, Ref } from "react";

import styles from "./FloatingButton.module.css";
import { glassStyles } from "../glass";

/**
 * A small pill-shaped button that floats over content on glass, such as "Jump to latest". Its
 * parent places it and brings it with `Presence`'s rise arrival; its words fade in on their own.
 */
export function FloatingButton({
  children,
  onClick,
  className,
  ref,
}: {
  children: ReactNode;
  onClick: () => void;
  className?: string | undefined;
  ref?: Ref<HTMLButtonElement> | undefined;
}) {
  return (
    <button
      ref={ref}
      type="button"
      className={[glassStyles.pill, styles.pill, className].filter(Boolean).join(" ")}
      // Glass, which a view never fades as a whole (ADE motion, "Changing views").
      data-glass="pill"
      onClick={onClick}
    >
      <span>{children}</span>
    </button>
  );
}
