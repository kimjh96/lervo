import { FloatingCard } from "@lervo/ui";

/**
 * A floating card with a question, as the question card docks above the reply card: as wide as
 * its place, up to the start card's width, as the question card follows the reply card's.
 */
export function FloatingCardDemo() {
  return (
    <FloatingCard
      aria-label="Question"
      style={{
        width: "100%",
        maxWidth: "var(--layout-start-max-width)",
        padding: "var(--space-12) var(--space-10) var(--space-10) var(--space-16)",
      }}
    >
      <p style={{ margin: 0 }}>Which base should the fix build on?</p>
    </FloatingCard>
  );
}
