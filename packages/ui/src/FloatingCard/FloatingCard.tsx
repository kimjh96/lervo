import type { ComponentProps } from "react";

import { cardGlassStyles } from "../card-glass";
import styles from "./FloatingCard.module.css";

/**
 * A card that floats over the conversation, such as the question card docked above the reply card
 * (ADE craft rules, 1): the floating-card surface over the overlay blur, with its own shadow and no
 * drawn edge. It is glass, which a view never fades as a whole (ADE motion, "Changing views").
 *
 * `className` sets only how the card lays out what it holds, its padding and direction; the card's
 * material is this component's alone (`scripts/check-surfaces.mjs`).
 */
export function FloatingCard(props: ComponentProps<"section">) {
  const { className, ...rest } = props;
  return (
    <section
      {...rest}
      className={[cardGlassStyles.card, styles.card, className].filter(Boolean).join(" ")}
      data-glass="card"
    />
  );
}
