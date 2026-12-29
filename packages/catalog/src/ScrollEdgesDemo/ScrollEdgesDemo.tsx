// The demo of a list's scroll edges (ADE motion, "Scroll edges"): scrolled to its top, only the
// bottom edge fades; in the middle both do; at its end only the top does.
import { ListRow, scrollEdgesClass, useScrollEdges } from "@lervo/ui";

const TITLES = [
  "Fix the flaky test",
  "Review the release",
  "Tidy the docs",
  "Plan the next sprint",
  "Footer alignment",
  "Release notes",
  "Image preview regression",
  "Turn summary rules",
  "Room batch delivery",
  "Hosts mockup",
];

export function ScrollEdgesDemo() {
  const list = useScrollEdges<HTMLDivElement>();
  return (
    <div
      ref={list}
      className={scrollEdgesClass}
      style={{
        width: "var(--layout-sidebar-width)",
        height: "var(--size-demo)",
        overflowY: "auto",
      }}
    >
      {TITLES.map((title) => (
        // Rows press as the sidebar's do, so the scrolling list is reached by its rows.
        <ListRow key={title} current={false} label={title} onClick={() => {}} />
      ))}
    </div>
  );
}
