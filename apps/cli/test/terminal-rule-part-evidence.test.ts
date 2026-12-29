// ADR-0719, Bora's review of #1145: a session start's part handlers count their rules as delivered
// only by the evidence each leaves of what it printed. A part that never ran, failed, or printed
// other text than the session's next call sees leaves that call to send the rules in full.
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  deliveries,
  hook,
  repository,
  required,
  sessionStart,
  tool,
} from "./knowledge-delivery-fixture.js";

const homes: string[] = [];
const originalHome = process.env.HOME;
let transcriptPath = "";
beforeEach(async () => {
  // The transcript must sit under the provider's own directory, owned by this user.
  const home = await mkdtemp(resolve(tmpdir(), "lervo-rule-part-home-"));
  homes.push(home);
  process.env.HOME = home;
  await mkdir(resolve(home, ".claude/projects/fixture"), { recursive: true });
  transcriptPath = resolve(home, ".claude/projects/fixture/session-1.jsonl");
  await writeFile(transcriptPath, `${JSON.stringify({ type: "user", message: "earlier" })}\n`);
});
afterEach(async () => {
  process.env.HOME = originalHome;
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

const COMMAND =
  'node "$(git rev-parse --show-toplevel)/.lervo/generated/terminal-hooks/runtime-v2.mjs" --provider claude --contract 2';

/** A repository whose Claude settings run the four part handlers. */
async function withParts(): Promise<string> {
  const root = await repository();
  await mkdir(resolve(root, ".claude"), { recursive: true });
  await writeFile(
    resolve(root, ".claude/settings.json"),
    JSON.stringify({
      hooks: {
        SessionStart: [
          {
            matcher: "startup|clear|compact",
            hooks: [1, 2, 3, 4].map((part) => ({
              type: "command",
              command: `${COMMAND} --rule-part ${part}`,
            })),
          },
        ],
      },
    }),
  );
  return root;
}

const start = (root: string) => sessionStart(root, "startup", { transcript_path: transcriptPath });
const part = (root: string, index: number) =>
  hook(root, ["--rule-part", String(index)], {
    hook_event_name: "SessionStart",
    source: "startup",
    transcript_path: transcriptPath,
  });
const read = (root: string) => tool(root, "Read", { file_path: resolve(root, "apps/a.ts") });
const ruleFile = (root: string) => resolve(root, `docs/instructions/generated/${required}.md`);

describe("rule part evidence (ADR-0719)", () => {
  it("counts a printed part as delivered at the next call, and records it loaded at the start", async () => {
    const root = await withParts();
    // The base leaves the rule to the part handler, which carries it whole.
    expect((await start(root)).hookSpecificOutput!.additionalContext!).not.toContain(
      "Respond in Korean.",
    );
    expect((await part(root, 1)).hookSpecificOutput?.additionalContext).toContain(
      "Respond in Korean.",
    );
    const call = await read(root);
    expect(call.hookSpecificOutput?.additionalContext).toContain("Split CLI modules");
    expect(call.hookSpecificOutput?.additionalContext).not.toContain("Respond in Korean.");
    const recorded = await deliveries(root);
    expect(
      recorded.find(
        (delivery) =>
          delivery.trigger === "session_start" && (delivery.loadedRuleIds as string[]).length > 0,
      ),
    ).toMatchObject({
      loadedRuleIds: [required],
    });
  });

  it("leaves no rule of a subagent's start to a part, which answers the session alone (ADR-0941)", async () => {
    const root = await withParts();
    const answer = await sessionStart(root, "compact", {
      agent_id: "sub-1",
      transcript_path: transcriptPath,
    });
    expect(answer.hookSpecificOutput!.additionalContext!).toContain("Respond in Korean.");
  });

  it("builds the set from the checkout's rules in a repository whose store this host never made", async () => {
    // Bora's case (a): the part handler is the first to open the store.
    const root = await withParts();
    expect((await part(root, 1)).hookSpecificOutput?.additionalContext).toContain(
      "Respond in Korean.",
    );
  });

  it("sends the rules in full at the next call when no part left evidence", async () => {
    // Bora's case (b): a part that never ran, failed, or timed out leaves nothing.
    const root = await withParts();
    await start(root);
    const call = await read(root);
    expect(call.hookSpecificOutput?.additionalContext).toContain("Respond in Korean.");
    expect(
      (await deliveries(root)).some(
        (delivery) =>
          delivery.trigger === "session_start" &&
          (delivery.loadedRuleIds as string[]).includes(required),
      ),
    ).toBe(false);
  });

  it("sends a rule again when it changed after the part printed it", async () => {
    // Bora's case (c): the evidence keeps the hash the part printed, not the one read later.
    const root = await withParts();
    await start(root);
    await part(root, 1);
    const text = await readFile(ruleFile(root), "utf8");
    await writeFile(
      ruleFile(root),
      text.replace("Respond in Korean.", "Respond in Korean, briefly."),
    );
    const call = await read(root);
    // The changed text arrives in full; the part's older text never counts as the current one.
    expect(call.hookSpecificOutput?.additionalContext).toContain("Respond in Korean, briefly.");
  });

  it("ignores evidence of an earlier start of the session", async () => {
    const root = await withParts();
    await start(root);
    await part(root, 1);
    // A compaction starts a new epoch at a later transcript size; the old part counts for nothing.
    await writeFile(transcriptPath, `${JSON.stringify({ type: "summary" })}\n`.repeat(3), {
      flag: "a",
    });
    await sessionStart(root, "compact", { transcript_path: transcriptPath });
    const call = await read(root);
    expect(call.hookSpecificOutput?.additionalContext).toContain("Respond in Korean.");
  });

  it("ignores the epoch of an earlier start that a compaction could not replace", async () => {
    const root = await withParts();
    await start(root);
    await part(root, 1);
    // The session made no call since, so the earlier start's evidence still waits.
    const epochs = resolve(root, ".lervo/state/terminal-integration/epochs");
    await chmod(epochs, 0o500);
    try {
      const answer = await sessionStart(root, "compact", { transcript_path: transcriptPath });
      expect(answer.hookSpecificOutput?.additionalContext).toContain(
        "Lervo could not replace the record of this session's earlier start",
      );
      const call = await read(root);
      expect(call.hookSpecificOutput?.additionalContext).toContain("Respond in Korean.");
    } finally {
      await chmod(epochs, 0o700);
    }
  });
});
