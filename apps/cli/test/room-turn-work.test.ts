import type { HostedDecodedContent } from "@lervo/adapter-contract";
import { describe, expect, it } from "vitest";

import { withoutShellOutput } from "../src/lervo-command-detail.js";
import { exchangeGroup } from "../src/room-exchange-groups.js";
import { commandWork, eventWork } from "../src/room-turn-work.js";

describe("what a command changed outside its conversation", () => {
  it("reads a forge change, by the number it acted on", () => {
    expect(commandWork("gh pr comment 921 --body-file /tmp/a.md")).toEqual(["gh #921"]);
    expect(commandWork("gh issue comment 921 -b x")).toEqual(["gh #921"]);
    expect(commandWork("gh pr review https://github.com/o/r/pull/7 --approve")).toEqual(["gh #7"]);
    expect(commandWork("cd /repo && gh pr merge 3 --squash")).toEqual(["gh #3"]);
    expect(commandWork("gh pr create --fill")).toEqual(["gh pr"]);
  });

  it("reads a Lervo command only when it changes what others see", () => {
    expect(commandWork("lervo plan add --title x")).toEqual(["lervo plan"]);
    expect(commandWork("lervo upgrade --root ~/axli --apply --json")).toEqual(["lervo upgrade"]);
    expect(commandWork("lervo upgrade --root ~/axli --json")).toEqual([]);
    expect(commandWork("lervo repository release --root ~/axli")).toEqual(["lervo repository"]);
    expect(commandWork("lervo workstream update --apply-now --patch '{}'")).toEqual([]);
    expect(commandWork("lervo workspace send --workspace w --from a --json")).toEqual([]);
    expect(commandWork("lervo terminal declare --provider claude --stdin")).toEqual([]);
  });

  it("counts nothing for a read, an unknown command, or a line it cannot read", () => {
    expect(commandWork("gh pr view 921 --json state")).toEqual([]);
    expect(commandWork("gh pr comment 921 --web")).toEqual([]);
    expect(commandWork("~/backup.sh before-raise-axli axli")).toEqual([]);
    expect(commandWork("gh pr comment 921 --body 'unclosed")).toEqual([]);
  });

  it("never reads a command quoted in a here-document or printed", () => {
    expect(commandWork("cat > /tmp/n <<'EOF'\ngh pr comment 921 -b x\nEOF")).toEqual([]);
    expect(commandWork("echo gh pr comment 921 -b x")).toEqual([]);
    const after = "cat > /tmp/n <<'EOF'\nnote\nEOF\ngh pr comment 921 --body-file /tmp/n";
    expect(commandWork(after)).toEqual(["gh #921"]);
  });
});

describe("what a tool call changed", () => {
  const event = (content: Partial<HostedDecodedContent>) => ({
    kind: "item" as const,
    content: {
      kind: "tool_activity",
      name: "Bash",
      status: "succeeded",
      calls: 1,
      ...content,
    } as HostedDecodedContent,
    createdAtMs: 1,
  });
  const edit = (path: string) =>
    event({
      name: "Edit",
      detail: {
        subject: { kind: "path", text: path },
        preview: { format: "diff", lines: ["+a"], omittedLines: 0, omittedAt: 1 },
      },
    });

  it("counts a call that succeeded, never one that failed", () => {
    expect(eventWork(event({ command: "gh pr comment 9 -b x" }))).toEqual(["gh #9"]);
    expect(eventWork(event({ command: "gh pr comment 9 -b x", status: "failed" }))).toEqual([]);
  });

  it("counts a file changed in the agent's own worktree only", () => {
    expect(eventWork(edit("src/a.ts"))).toEqual(["file src/a.ts"]);
    expect(eventWork(edit("/tmp/note.md"))).toEqual([]);
    expect(eventWork(edit("~/note.md"))).toEqual([]);
    const read = { subject: { kind: "path" as const, text: "src/a.ts" } };
    expect(eventWork(event({ name: "Read", detail: read }))).toEqual([]);
  });

  it("keeps the command inside the resident process", () => {
    const { content } = event({ command: "gh pr comment 9 -b secret" });
    expect(JSON.stringify(withoutShellOutput(content))).not.toContain("secret");
  });
});

describe("the agents who talk back and forth", () => {
  const edges = (...pairs: string[]) => pairs.map((pair) => ({ from: pair[0]!, to: pair[1]! }));

  it("is empty until a chain of deliveries comes back", () => {
    expect(exchangeGroup(edges("ab"), { from: "b", to: "c" }).size).toBe(0);
    expect([...exchangeGroup(edges("ab"), { from: "b", to: "a" })].sort()).toEqual(["a", "b"]);
    expect([...exchangeGroup(edges("ab", "bc"), { from: "c", to: "a" })].sort()).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  it("keeps two pairs apart, and an agent no one heard from out", () => {
    const pairs = edges("ab", "ba", "cd", "ax");
    expect([...exchangeGroup(pairs, { from: "d", to: "c" })].sort()).toEqual(["c", "d"]);
    expect([...exchangeGroup(pairs, { from: "a", to: "b" })].sort()).toEqual(["a", "b"]);
  });
});
