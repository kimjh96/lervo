// The checks of a room's failed reads, which `check-main-area.mjs` runs: a read that fails says so
// with its code where it failed, whoever spoke first or last in the room. Both failures were compared
// with the room's timeline, which starts and ends at other items than the lead's window the reads
// ask from, so a failed "Jump to latest" said nothing in a team's room (pli_49250145).
/* global document -- handed to the page */
import assert from "node:assert/strict";

import { assertCardGlass } from "./card-glass-on-page.mjs";
import { settle } from "./page-settle.mjs";

/** The code the room's reads are refused with (`harness/main-area/team-room.ts`). */
const CODE = "request_timeout";

/** The failures shown, as a reader gets them. */
const alerts = (page) => page.locator('[role="alert"]:visible').allTextContents();

/** How far the failure's card stands from the middle of the jump it belongs to, in px. */
const cardOffCenter = (page) =>
  page.evaluate(() => {
    const middle = (element) => {
      const box = element.getBoundingClientRect();
      return box.left + box.width / 2;
    };
    const jump = [...document.querySelectorAll("button")].find(
      (button) => button.textContent.trim() === "Jump to latest",
    );
    const alert = [...document.querySelectorAll('[role="alert"]')].find((candidate) =>
      candidate.textContent.includes("latest messages"),
    );
    return Math.abs(middle(alert.parentElement) - middle(jump));
  });

/** Each check by its name; `open` shows a conversation at rest, whose place the room takes. */
export const failedReadChecks = (theme, open) => [
  [
    `a room says why its earlier page and its jump to the latest failed, in ${theme}`,
    async (page) => {
      await open(page);
      await page.evaluate(() => globalThis.__mainArea.showTeamRoom());
      await settle(page);
      await page.getByRole("button", { name: "Jump to latest" }).click();
      await settle(page);
      const latest = `Lervo could not show the latest messages (${CODE}).`;
      assert.deepEqual(
        (await alerts(page)).filter((text) => text === latest),
        [latest],
        `${theme}: the failed jump says nothing`,
      );
      const off = await cardOffCenter(page);
      assert.ok(off <= 1, `${theme}: the card stands ${off} px off the middle of its jump`);
      // The failure's card and the reply card: the two parts that wear the card glass.
      await assertCardGlass(page, `a failed jump, ${theme}`, 2);
      await page.evaluate(() => {
        document.querySelector('[role="log"]').scrollTop = 0;
      });
      await settle(page);
      const start = await page.locator('[role="log"] [role="alert"]').allTextContents();
      assert.equal(start.length, 1, `${theme}: the failed earlier page says nothing`);
      assert.ok(start[0].includes(`(${CODE})`), `${theme}: the earlier page says ${start[0]}`);
    },
  ],
];
