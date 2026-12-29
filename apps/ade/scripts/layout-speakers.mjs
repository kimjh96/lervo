// The layout check's changes of speaker (ADE design patterns, "A run of tool lines"). Every change
// of speaker keeps the same room above its speaker line, `space.20` and the line's own `space.12`,
// wherever it lands: after another speaker's run, after a message, or before a message. Only one
// speaker's consecutive tool lines sit `space.4` apart. On 2026-12-07 a run after another agent's
// run sat 16 px below it, since a row knew only the kind before it and not who said it
// (pli_d9d48b16). The rooms are tokens, so the check reads them from the tokens.
/* global document -- handed to the page */
import assert from "node:assert/strict";

import { REPOSITORY_ROOT } from "./interface-sources.mjs";
import { readTokensSync } from "./token-file.mjs";

const SPACE = readTokensSync(REPOSITORY_ROOT, "layout").space;
const px = (step) => Number.parseFloat(SPACE[step].$value);
/** The room above a speaker line, and between two of one speaker's tool lines. */
const BETWEEN_SPEAKERS = px("20") + px("12");
const WITHIN_RUN = px("4");

/**
 * Each row after the first: whether its speaker changes, its kind and the kind before it, and the
 * room from what the row before it shows to what it shows first: its speaker line where it has
 * one. What a row shows ends at the last box its contents draw, so neither row's padding counts.
 */
const readRooms = (page, items) =>
  page.evaluate((items) => {
    // The speaker line is the paragraph that opens with an agent's mark.
    const line = "p:has([data-color])";
    const rows = [...document.querySelectorAll("[data-index]")];
    return rows.slice(1).map((row, index) => {
      const range = document.createRange();
      range.selectNodeContents(rows[index]);
      const above = range.getBoundingClientRect().bottom;
      const first = row.querySelector(line) ?? row.firstElementChild;
      return {
        ...items[index + 1],
        lined: row.querySelector(line) !== null,
        kind: row.dataset.kind,
        follows: row.dataset.follows,
        room: first.getBoundingClientRect().top - above,
      };
    });
  }, items);

export const speakerChecks = {
  "a change of speaker keeps one room wherever it lands; only one speaker's run sits close": async (
    page,
  ) => {
    const items = await page.evaluate(() => globalThis.__layout.speakers());
    await page.waitForTimeout(100);
    const rooms = await readRooms(page, items);
    const changes = rooms.filter(({ speaks }) => speaks);
    for (const { row, speaks, lined } of rooms)
      assert.equal(lined, speaks, `${row} shows a speaker line only where its speaker changes`);
    const runs = rooms.filter(
      ({ speaks, kind, follows }) =>
        !speaks && kind === "tool_activity" && follows === "tool_activity",
    );
    // The scene holds every kind of change and a run within one speaker, so neither list is empty.
    for (const [kind, follows] of [
      ["tool_activity", "tool_activity"],
      ["agent_message", "tool_activity"],
      ["tool_activity", "agent_message"],
      ["agent_message", "agent_message"],
    ])
      assert.ok(
        changes.some((change) => change.kind === kind && change.follows === follows),
        `the room shows no change of speaker at a ${kind} after a ${follows}`,
      );
    assert.ok(runs.length > 0, "the room shows no run of one speaker's tool lines");
    for (const { row, kind, follows, room } of changes)
      assert.ok(
        Math.abs(room - BETWEEN_SPEAKERS) < 0.5,
        `the speaker changes at ${row}, a ${kind} after a ${follows}, ${room} px below it; every change keeps ${BETWEEN_SPEAKERS} px`,
      );
    for (const { row, room } of runs)
      assert.ok(
        Math.abs(room - WITHIN_RUN) < 0.5,
        `${row} sits ${room} px below the same speaker's tool line; a run keeps ${WITHIN_RUN} px`,
      );
  },
};
