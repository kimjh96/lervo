// The motion harness's scenes of places held inside places (ADE motion, rule 3): a list's place
// inside its arriving room, content that comes to a place while its holder arrives, a row that
// rises inside a room that leaves and comes back, and a place inside an arriving view.
import type { ReactNode } from "react";

import { Presence, ViewPresence } from "@lervo/ui";
import type { Workspace } from "../../src/features/workspaces";
import { WorkspaceRows } from "../../src/features/workspaces/view/WorkspaceRows/WorkspaceRows";

/** The words the scenes show; a harness has no message catalog. */
const PROJECTS = "Projects";
const PROJECT = "lervo";

const ROW = { workspaceId: "wsp_held", title: PROJECT, sessions: [] } as unknown as Workspace;
const NONE = new Set<string>();
const NO_PLACES = new Map<string, never>();

export const HELD_SCENES: Record<
  string,
  { readonly width: number; readonly states: readonly (() => ReactNode)[] }
> = {
  // The project list's room arrives with the list inside it, as the top-left project switcher
  // opens: the room's `Presence` holds the list's own `Presence` (pli_7361879e).
  "nested-arrival": {
    width: 320,
    states: [false, true, false].map((open) => () => (
      <Presence dwell={false}>
        {open ? (
          <div>
            <span>{PROJECTS}</span>
            <Presence>
              <ul>
                <li>{PROJECT}</li>
              </ul>
            </Presence>
          </div>
        ) : null}
      </Presence>
    )),
  },
  // Content comes to an empty place while the place's holder still arrives, as a message's image
  // that finished reading while its conversation faded in (pli_31daa156).
  "late-arrival-in-holder": {
    width: 320,
    states: [null, false, true].map((read) => () => (
      <Presence dwell={false}>
        {read === null ? null : (
          <div>
            <span>{PROJECTS}</span>
            <Presence as="span" held fill>
              {read ? <span>{PROJECT}</span> : null}
            </Presence>
          </div>
        )}
      </Presence>
    )),
  },
  // A workspace row that starts while its room leaves and comes back: the room leaves while the
  // row still rises, a later change restarts that leaving, and the room returns (Bora,
  // pli_65b9760e). State 1 starts the row again in the same room.
  "row-returns-mid-arrival": {
    width: 320,
    states: (
      [
        ["Projects", 1],
        ["Projects", 2],
        ["Saved", 0],
        ["Restarted", 0],
        ["Projects", 2],
      ] as const
    ).map(([room, row]) => () => (
      <Presence contentKey={room} dwell={false}>
        {row === 0 ? (
          <span>{room}</span>
        ) : (
          <WorkspaceRows
            rows={[{ item: ROW, leaving: false }]}
            moved={new Set([String(row)])}
            placeKey={() => String(row)}
            places={NO_PLACES}
            revealed={NONE}
          />
        )}
      </Presence>
    )),
  },
  // A view arrives with a place of its own inside it, as a conversation arrives with its parts.
  "nested-view-arrival": {
    width: 600,
    states: ["Fix the flaky test", "Ship the release"].map((words) => () => (
      <div style={{ display: "flex", height: "200px" }}>
        <ViewPresence view={words}>
          <p style={{ margin: "var(--space-24)" }}>{words}</p>
          {words === "Ship the release" ? (
            <Presence>
              <span>{PROJECT}</span>
            </Presence>
          ) : null}
        </ViewPresence>
      </div>
    )),
  },
};
