// The checks of a reply that waits in a room, which `check-main-area.mjs` runs: it says it waits
// until the agent it went to answers or ends its turn. The mark was decided from the room's
// timeline, where any agent's item counted as the answer (pli_8bfa64e0), and then from the members
// that read "Working", so an agent that asked the owner mid-turn (pli_94e6800b), or a member list
// that emptied for a moment (pli_2c795879), took it away for good.
import assert from "node:assert/strict";

import { settle } from "./page-settle.mjs";

const WAITS = "Queued · the agent reads it at its next step";

/** How many replies say they wait, as a reader sees them. */
const waiting = (page) => page.getByText(WAITS).filter({ visible: true }).count();

/** Calls one of the harness's drivers, and lets the page come to rest. */
async function drive(page, name, ...args) {
  await page.evaluate(([call, given]) => globalThis.__mainArea[call](...given), [name, args]);
  await settle(page);
}

/** Each check by its name; `open` shows a conversation at rest, whose place the room takes. */
export const waitingReplyChecks = (theme, open) => [
  [
    `a reply in a room waits until the agent it went to answers, in ${theme}`,
    async (page) => {
      await open(page);
      await drive(page, "showWaitingReply", "lead", { lead: "working", joined: "idle" });
      assert.equal(await waiting(page), 1, `${theme}: another agent's line ended the reply's wait`);
      await drive(page, "leadAnswers");
      assert.equal(await waiting(page), 0, `${theme}: the reply still waits after its answer`);
    },
  ],
  ...["lead", "joined"].map((to) => [
    `a reply to the ${to} agent waits while that agent asks the owner mid-turn, in ${theme}`,
    async (page) => {
      const other = to === "lead" ? "joined" : "lead";
      const statuses = (status) => ({ [to]: status, [other]: "idle" });
      await open(page);
      await drive(page, "showWaitingReply", to, statuses("working"));
      assert.equal(await waiting(page), 1, `${theme}: a reply sent during a turn does not wait`);
      await drive(page, "setStatuses", statuses("needs_user"));
      assert.equal(await waiting(page), 1, `${theme}: asking the owner ended the reply's wait`);
      await drive(page, "setStatuses", statuses("working"));
      assert.equal(await waiting(page), 1, `${theme}: the wait did not outlast the owner's answer`);
      await drive(page, "setStatuses", statuses("idle"));
      assert.equal(await waiting(page), 0, `${theme}: the reply still waits after the turn ended`);
    },
  ]),
  [
    `a reply to a joined agent waits on when the room's member list empties and returns, in ${theme}`,
    async (page) => {
      await open(page);
      await drive(page, "showWaitingReply", "joined", { lead: "idle", joined: "working" });
      assert.equal(await waiting(page), 1, `${theme}: a reply sent during a turn does not wait`);
      await drive(page, "followRoomAnew");
      assert.equal(await waiting(page), 1, `${theme}: the list's return ended the reply's wait`);
    },
  ],
];
