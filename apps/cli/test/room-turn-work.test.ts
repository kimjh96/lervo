import type { HostedDecodedContent, HostedToolCall } from "@lervo/adapter-contract";
import { shellCommandReport } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { callReport, CREDIT_MS, TurnWorkLedger } from "../src/room-turn-work.js";
import { wokenByTalk } from "../src/wake-by-talk.js";

const targets = (command: string) => shellCommandReport(command).targets;
const activity = (
  call: HostedToolCall | undefined,
  status: "succeeded" | "failed" | "running" = "succeeded",
): HostedDecodedContent => ({
  kind: "tool_activity",
  name: "Bash",
  status,
  calls: 1,
  ...(call === undefined ? {} : { call }),
});

describe("what a shell command changed", () => {
  it("reads forge writes and state-changing Lervo commands, past a long here-document", () => {
    const note = `cat > n.md <<'EOF'\n${"gh pr merge 1\n".repeat(60)}EOF\n`;
    expect(targets(`${note}gh pr comment 921 --body-file n.md`)).toEqual(["forge 921"]);
    expect(targets("gh issue comment '#734' --body x && gh pr create --fill")).toEqual([
      "forge 734",
      "forge create",
    ]);
    expect(targets("gh api repos/o/r/issues/921/comments -f body=x")).toEqual(["forge 921"]);
    expect(targets("gh run rerun 12 --failed && lervo plan done pli_1 --reason x")).toEqual([
      "forge run",
      "lervo plan pli_1",
    ]);
    expect(targets("lervo repository release --root a && lervo upgrade --root a --apply")).toEqual([
      "lervo release",
      "lervo upgrade a",
    ]);
  });

  it("takes no change from reads, rehearsals, quoted text, a commit, a push, or a merge", () => {
    for (const command of [
      "gh pr view 921",
      "gh api repos/o/r/issues/921/comments",
      "lervo upgrade --apply --help",
      "lervo upgrade --json",
      "lervo repository holds",
      "gh pr comment 921 --dry-run",
      "echo 'gh pr comment 921'",
      "gh pr comment 921 --body x || true",
      "git commit -m x; git push; gh pr merge 921",
      "lervo plan add --kind finding --title later",
    ])
      expect(targets(command), command).toEqual([]);
  });

  it("takes no change from a command that may have failed or not run while the line succeeded", () => {
    for (const command of [
      "gh pr comment 921 --body x; echo done",
      "gh pr comment 921 --body x\necho done",
      "gh pr comment 921 --body x | tail -1",
      "gh pr comment 921 --body x &",
      "gh pr comment 921 --body x && echo sent; echo done",
      "(gh pr comment 921 --body x); echo done",
      "gh pr view 921 || gh pr comment 921 --body x",
      "if true; then gh pr comment 921 --body x; fi",
      "set -e; gh pr comment 921 --body x && echo sent; echo done",
      "set -e; gh pr comment 921 --body x | tail -1; echo done",
      "set -e; if false; then gh pr comment 921 --body x; fi; echo done",
    ])
      expect(shellCommandReport(command), command).toMatchObject({ targets: [], looked: true });
  });

  it("takes a change from a command the line's success proves", () => {
    for (const command of [
      "gh pr comment 921 --body x",
      "gh pr comment 921 --body x\n",
      "cd repo; gh pr comment 921 --body x",
      "gh pr comment 921 --body x && echo sent",
      "(cd repo && gh pr comment 921 --body x) && echo sent",
      "true && gh pr comment 921 --body x",
      "set -eu; gh pr comment 921 --body x; echo done",
      "set -euo pipefail\ngh pr comment 921 --body x | tail -1\necho done",
    ])
      expect(targets(command), command).toEqual(["forge 921"]);
  });

  it("takes bookkeeping and talk for nothing, and a line it cannot follow for unread", () => {
    for (const command of [
      "lervo workstream update --actor agent --patch '{}'",
      "cd repo && lervo workspace send --workspace wsp_1 --json",
      "sleep 5; echo done",
    ])
      expect(shellCommandReport(command), command).toEqual({
        targets: [],
        looked: false,
        unread: false,
      });
    expect(shellCommandReport("echo 'open")).toEqual({ targets: [], looked: true, unread: true });
  });
});

describe("what a tool call did", () => {
  it("takes an edit in the agent's worktree for a change, and one elsewhere for a look", () => {
    const edit = (inside: boolean) =>
      callReport(activity({ kind: "edit", path: "src/a.ts", inside }));
    expect(edit(true)).toMatchObject({ targets: ["edit src/a.ts"] });
    expect(edit(false)).toMatchObject({ targets: [], look: expect.any(String) });
  });

  it("takes a failed or background call for no change, and a call without input for unseen", () => {
    const shell = { kind: "shell", command: "gh pr comment 9 --body x" } as const;
    expect(callReport(activity(shell, "failed"))).toMatchObject({ targets: [], look: null });
    expect(callReport(activity(shell, "running"))).toBeNull();
    expect(callReport(activity({ ...shell, background: true }))).toMatchObject({ targets: [] });
    expect(callReport(activity(undefined))).toBe("unseen");
  });

  it("credits one target once in 30 minutes, or again after finished work", () => {
    const ledger = new TurnWorkLedger();
    const report = { targets: ["forge 921"], look: null, unread: false };
    const judge = (atMs: number) => ledger.judge("wsp_1", "agt_a", report, atMs);
    expect(judge(0)).toBe("changed");
    expect(judge(CREDIT_MS - 1)).toBe("nothing");
    expect(judge(CREDIT_MS)).toBe("changed");
    ledger.renew("wsp_1", "agt_a");
    expect(judge(CREDIT_MS + 1)).toBe("changed");
    expect(ledger.judge("wsp_1", "agt_b", report, CREDIT_MS + 1)).toBe("changed");
  });

  it("takes a look the agent makes again and again for nothing", () => {
    const ledger = new TurnWorkLedger();
    const look = { targets: [], look: "same", unread: false };
    const judged = [0, 20, 40, 60].map((minute) =>
      ledger.judge("wsp_1", "agt_a", look, minute * 60_000),
    );
    expect(judged).toEqual(["looked", "nothing", "nothing", "nothing"]);
  });
});

describe("a wake that talk made", () => {
  it("is one for a comment, an answer, or a captured promise", () => {
    expect(wokenByTalk({})).toBe(true);
    expect(wokenByTalk({ wait: { event: "review_commented" } })).toBe(true);
    expect(wokenByTalk({ wait: { event: "room_answered" } })).toBe(true);
    expect(wokenByTalk({ wait: { event: "ci_completed" } })).toBe(false);
    expect(wokenByTalk({ wait: { event: "pr_merged" } })).toBe(false);
  });
});
