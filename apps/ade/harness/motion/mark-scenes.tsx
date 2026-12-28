// The motion harness's mark group scenes (ADE motion, "Working status"): a group of marks in the
// working ring as a sidebar row draws it, when a mark arrives, when the row counts agents past its
// three places, and when an agent's work goes on in the background and its mark moves behind.
import type { ReactNode } from "react";

import { StatusRing } from "@lervo/ui";
import { MarkStack } from "../../src/features/agents/view/MarkStack/MarkStack";

/** The ring's name; a harness has no message catalog. */
const WORKING = "Working";

/** Three agents a group of marks can show, each with no picture. */
const GROUP = ["Ada", "Ben", "Cleo"].map((name) => ({
  agentId: `agt_${name}`,
  displayName: name,
  mark: null,
}));

/** A group of the first `count` agents' marks in the working ring, as a sidebar row draws it. */
const group = (count: number) => () => (
  <span data-probe="group" style={{ display: "inline-flex" }}>
    <StatusRing tone="working" label={WORKING}>
      <MarkStack agents={GROUP.slice(0, count)} />
    </StatusRing>
  </span>
);

/**
 * Ada's, Ben's, and Cleo's places in the working ring, as a sidebar row draws them for a crowd of
 * `count` agents: Cleo's place shows the count over her mark once there are more than three.
 */
const crowd = (count: number) => () => (
  <span data-probe="group" style={{ display: "inline-flex" }}>
    <StatusRing tone="working" label={WORKING}>
      <MarkStack agents={GROUP} count={count} />
    </StatusRing>
  </span>
);

/**
 * Ada's and Ben's marks in the working ring, as `WorkingMarks` orders them: the `working` agents
 * first, then the one whose work goes on in the background, each in its place.
 */
const placedGroup = (working: readonly string[]) => () => {
  const agents = GROUP.slice(0, 2).toSorted(
    (a, b) => Number(!working.includes(a.agentId)) - Number(!working.includes(b.agentId)),
  );
  return (
    <span data-probe="group" style={{ display: "inline-flex" }}>
      <StatusRing tone="working" label={WORKING}>
        <MarkStack
          agents={agents}
          placeOf={(agent) => (working.includes(agent.agentId) ? "working" : "left")}
        />
      </StatusRing>
    </span>
  );
};

export const MARK_SCENES: Record<
  string,
  { readonly width: number; readonly states: readonly (() => ReactNode)[] }
> = {
  // Two marks, then a third: the second mark's cut opens as the third arrives.
  "mark-group": {
    width: 240,
    states: [group(2), group(3)],
  },
  // Three agents, then four and five, as a sidebar row counts them past its three places.
  "mark-count": {
    width: 240,
    states: [crowd(0), crowd(2), crowd(3)],
  },
  // Ada and Ben at work, then Ada gone on in the background, as a sidebar row orders them.
  "mark-order": {
    width: 240,
    states: [placedGroup(["agt_Ada", "agt_Ben"]), placedGroup(["agt_Ben"])],
  },
};
