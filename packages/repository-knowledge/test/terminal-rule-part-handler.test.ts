// ADR-0719: Claude settings carry one Lervo group of session-start handlers, one per part of the
// rules that apply to every action, beside the base block's handler.
import { describe, expect, it } from "vitest";

import { REPOSITORY_RULE_PART_HANDLERS } from "../src/knowledge-repository-rule-set.js";
import { mergeTarget } from "../src/terminal-integration-provider.js";
import {
  installedRuleParts,
  missingTerminalHookEvents,
  terminalHookCommand,
} from "../src/terminal-integration.js";

const base = terminalHookCommand("claude");
const everyPart = Array.from({ length: REPOSITORY_RULE_PART_HANDLERS }, (_, index) => index + 1);

function sessionStart(content: string): { matcher?: string; hooks: { command: string }[] }[] {
  return (JSON.parse(content) as { hooks: { SessionStart: [] } }).hooks.SessionStart;
}

describe("rule part handlers in provider settings (ADR-0719)", () => {
  it("adds one group of every part after the base handler, and keeps it on a second merge", () => {
    const merged = mergeTarget("claude", null);
    expect(merged.content).toBeDefined();
    const groups = sessionStart(merged.content!);
    expect(groups.map((group) => group.matcher ?? null)).toEqual([
      null,
      "startup|clear|compact|fork",
    ]);
    expect(groups[0]!.hooks.map((hook) => hook.command)).toEqual([base]);
    expect(groups[1]!.hooks.map((hook) => hook.command)).toEqual(
      everyPart.map((part) => `${base} --rule-part ${part}`),
    );
    const again = mergeTarget("claude", { content: merged.content!, contentHash: "sha256:x" });
    expect(again.content).toBe(merged.content);
    expect(installedRuleParts("claude", [merged.content!], "startup")).toBe(everyPart.length);
    expect(installedRuleParts("claude", [merged.content!], "compact")).toBe(everyPart.length);
    // A resume keeps what the session held, so no part runs then.
    expect(installedRuleParts("claude", [merged.content!], "resume")).toBe(0);
    // Codex has no session start, so it gets no part handlers.
    expect(mergeTarget("codex", null).content).not.toContain("--rule-part");
  });

  it("replaces an earlier part group, and refuses one shared with a user handler", () => {
    const earlier = {
      hooks: {
        SessionStart: [
          { hooks: [{ type: "command", command: base, timeout: 30 }] },
          { hooks: [{ type: "command", command: `${base} --rule-part 1`, timeout: 5 }] },
        ],
      },
    };
    const merged = mergeTarget("claude", { content: JSON.stringify(earlier), contentHash: "x" });
    const groups = sessionStart(merged.content!);
    expect(groups).toHaveLength(2);
    expect(groups[1]!.hooks).toHaveLength(everyPart.length);
    const shared = {
      hooks: {
        SessionStart: [
          { hooks: [{ type: "command", command: base, timeout: 30 }] },
          {
            hooks: [
              { type: "command", command: `${base} --rule-part 1` },
              { type: "command", command: "./mine.sh" },
            ],
          },
        ],
      },
    };
    expect(
      mergeTarget("claude", { content: JSON.stringify(shared), contentHash: "x" }).blocker,
    ).toMatchObject({ code: "conflicting_lervo_hook" });
  });

  it("counts parts only while each is present, and never takes a part for the base block", () => {
    const only = (parts: number[]) =>
      JSON.stringify({
        hooks: {
          SessionStart: [
            {
              matcher: "startup|clear|compact|fork",
              hooks: parts.map((part) => ({
                type: "command",
                command: `${base} --rule-part ${part}`,
              })),
            },
          ],
        },
      });
    expect(installedRuleParts("claude", [only([1, 2, 4])], "startup")).toBe(2);
    expect(installedRuleParts("codex", [only([1, 2])], "startup")).toBe(0);
    // Part handlers alone leave the base block's session start missing.
    expect(missingTerminalHookEvents("claude", [only(everyPart)], true)).toContainEqual({
      name: "SessionStart",
    });
  });
});
