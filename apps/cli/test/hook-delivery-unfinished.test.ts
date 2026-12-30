// pli_203e3eab: a break that a hook could not tell in time read as nothing to tell. The real hook
// now says so, keeps it, and its next call tells the break.
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { readHookDeliveryMisses } from "../src/hook-delivery-misses.js";
import { answerKnowledgeHook } from "../src/terminal-knowledge-hooks.js";
import { TERMINAL_HOOK_LIMITS, type TerminalHookLimits } from "../src/terminal-hook-limits.js";
import { writtenSendBackWithinHook } from "../src/written-send-back-delivery.js";
import { writtenTextAtStop } from "../src/written-text-stop.js";
import { limitedTo } from "./hook-delivery-fixture.js";
import {
  broken,
  now,
  openAsk,
  ROOM,
  session,
  states,
  useWrittenBreaksHome,
  whileBreaksHeld,
} from "./written-breaks-fixture.js";

useWrittenBreaksHome();

async function call(root: string, command: string, limits: Partial<TerminalHookLimits> = {}) {
  const out: string[] = [];
  await answerKnowledgeHook(
    {
      event: "PreToolUse",
      providerSessionId: session.providerSessionId,
      toolName: "Bash",
      toolInput: { command },
      toolUseId: "toolu_1",
      workingDirectory: root,
    },
    "claude",
    { cwd: root, stdout: (line) => out.push(line) },
    now,
    process.env,
    { ...TERMINAL_HOOK_LIMITS, ...limits },
  );
  return out.join("");
}
const missesOf = async (root: string) =>
  ((await readHookDeliveryMisses(root))?.misses ?? []).map(({ delivery, cause }) => [
    delivery,
    cause,
  ]);

describe("a tool call whose hook could not finish telling a break", () => {
  it.each([
    ["its record is held", "lock", { recordLock: 20 }],
    ["its time is over", "deadline", { writtenSendBack: 0 }],
    ["the whole hook's time is over", "deadline", { knowledge: 0 }],
  ] as const)(
    "says and records it when %s, and the next call tells it",
    async (_, cause, limits) => {
      const { root } = await broken();
      const unfinished = `hook_delivery_unfinished (written_send_back: ${cause}): `;
      const said = await whileBreaksHeld(root, () => call(root, "ls", limits));
      expect(said).toContain(unfinished);
      expect(said).not.toContain('"permissionDecision":"deny"');
      expect(await missesOf(root)).toEqual([["written_send_back", cause]]);
      expect(await states(root)).toEqual(["undelivered"]);
      const next = await call(root, "ls");
      expect(next).toContain('"permissionDecision":"deny"');
      expect(next).toContain("ADR-0968");
      expect(await call(root, "ls")).not.toContain("hook_delivery_unfinished");
      expect(await missesOf(root)).toHaveLength(1);
    },
  );

  it("says that it let a push without hooks run when it could not read the opt-in", async () => {
    const { root } = await broken();
    await call(root, "ls");
    const push = "git push --no-verify origin main";
    expect(await call(root, push)).not.toContain("repository_hooks");
    await writeFile(resolve(root, ".git/config"), "[");
    expect(await call(root, push)).toContain("hook_delivery_unfinished (repository_hooks: failed");
    expect(await missesOf(root)).toContainEqual(["repository_hooks", "failed"]);
  });
});

const stderr = () => undefined;

describe("a turn's end that could not look at the told breaks", () => {
  it("records it, and a later turn's end looks again", async () => {
    const { root, checkout } = await broken();
    await writtenSendBackWithinHook(checkout, session, now, ROOM, () => true);
    const stop = () =>
      writtenTextAtStop({ cwd: root, stderr }, "claude", session.providerSessionId, openAsk, false);
    const ample = limitedTo({ recordLock: 20 });
    await whileBreaksHeld(root, stop);
    ample();
    expect(await missesOf(root)).toEqual([["written_settle", "lock"]]);
    expect(await states(root)).toEqual(["delivered"]);
    await stop();
    expect(await states(root)).toEqual(["unanswered"]);
  });
});
