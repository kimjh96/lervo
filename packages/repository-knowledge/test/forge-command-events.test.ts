import { describe, expect, it } from "vitest";

import { observedForgeEvents, unreadForgeCall, type ForgeCommandContext } from "../src/index.js";
import { shellSimpleCommands } from "../src/shell-simple-commands.js";

const agentId = `agt_${"a".repeat(24)}`;
const occurredAt = "2026-12-01T10:00:00.000Z";
const context: ForgeCommandContext = { repository: "kimjh96/lervo", agentId, occurredAt };
const pr = (number: number, repository = "kimjh96/lervo") =>
  ({ kind: "pull_request", repository, number }) as const;

/** The events of `command`, as event name and target only. */
const observed = (command: string, overrides: Partial<ForgeCommandContext> = {}) =>
  observedForgeEvents(command, { ...context, ...overrides }).map(({ event, target }) => ({
    event,
    target,
  }));

describe("shell simple commands", () => {
  const texts = (command: string) =>
    shellSimpleCommands(command)?.map((words) => words.map((word) => word.text)) ?? null;

  it("splits at operators and removes quotes", () => {
    expect(texts(`cd a && gh pr merge 1 --squash; echo "x y" | tee 'z w' || true`)).toEqual([
      ["cd", "a"],
      ["gh", "pr", "merge", "1", "--squash"],
      ["echo", "x y"],
      ["tee", "z w"],
      ["true"],
    ]);
  });

  it("skips here-document bodies, substitutions, comments, and redirection targets", () => {
    const command = [
      `gh pr comment 5 --body "$(cat <<'EOF'`,
      `He said "gh pr merge 9" && left ) here`,
      `EOF`,
      `)" 2>&1 > out.log # gh pr close 7`,
      `cat <<-END >/dev/null`,
      `\tgh pr merge 3`,
      `\tEND`,
    ].join("\n");
    expect(texts(command)).toEqual([["gh", "pr", "comment", "5", "--body", ""], ["cat"]]);
  });

  it("marks words that depend on an expansion", () => {
    const words = shellSimpleCommands(`gh pr merge $PR "\${N}" "lit" \`x\` <(y)`)![0]!;
    expect(words.map((word) => word.dynamic)).toEqual([
      false,
      false,
      false,
      true,
      true,
      false,
      true,
      true,
    ]);
  });

  it("returns null for a line it cannot read exactly", () => {
    for (const command of [
      `echo "open`,
      `echo 'open`,
      "cat <<EOF\nno end",
      "echo $(open",
      "echo )",
    ])
      expect(shellSimpleCommands(command), command).toBeNull();
  });
});

describe("observed forge events", () => {
  it("reads gh pr merge, close, review, and comment with the session's agent and time", () => {
    expect(observedForgeEvents("gh pr merge 865 --squash --delete-branch", context)).toEqual([
      { event: "pr_merged", target: pr(865), agentId, occurredAt },
    ]);
    expect(observed("gh pr close 12")).toEqual([{ event: "pr_closed", target: pr(12) }]);
    expect(observed(`gh pr review 12 --approve -b "ok"`)).toEqual([
      { event: "review_commented", target: pr(12) },
    ]);
    expect(observed(`gh pr comment 12 --body-file - <<'EOF'\nre-review please\nEOF`)).toEqual([
      { event: "review_commented", target: pr(12) },
    ]);
    expect(observed(`gh pr close 12 --comment "superseded"`)).toEqual([
      { event: "review_commented", target: pr(12) },
      { event: "pr_closed", target: pr(12) },
    ]);
  });

  it("keeps a null agent for a session Lervo did not launch", () => {
    expect(observedForgeEvents("gh pr merge 1", { ...context, agentId: null })[0]?.agentId).toBe(
      null,
    );
  });

  it("names the repository from --repo or a pull request URL", () => {
    expect(observed("gh pr merge 5 -R other/repo")).toEqual([
      { event: "pr_merged", target: pr(5, "other/repo") },
    ]);
    expect(observed("gh pr merge --repo=github.com/other/repo 5")).toEqual([
      { event: "pr_merged", target: pr(5, "other/repo") },
    ]);
    expect(observed("gh pr merge https://github.com/other/repo/pull/5")).toEqual([
      { event: "pr_merged", target: pr(5, "other/repo") },
    ]);
    // A URL and a --repo that disagree name nothing exactly.
    expect(observed("gh pr merge -R a/b https://github.com/other/repo/pull/5")).toEqual([]);
  });

  it("leaves a pull request named by branch, or by none, for the forge to resolve", () => {
    expect(observed("gh pr merge feature/x")).toEqual([
      {
        event: "pr_merged",
        target: {
          kind: "pull_request_of_branch",
          repository: "kimjh96/lervo",
          branch: "feature/x",
        },
      },
    ]);
    expect(observed("gh pr review --approve")).toEqual([
      {
        event: "review_commented",
        target: { kind: "pull_request_of_branch", repository: "kimjh96/lervo", branch: null },
      },
    ]);
  });

  it("reads past assignments, pass-through runners, and a program path", () => {
    expect(observed("GH_PAGER= command /opt/homebrew/bin/gh pr merge 3")).toEqual([
      { event: "pr_merged", target: pr(3) },
    ]);
    expect(observed("env GH_REPO=x gh pr close 4")).toEqual([
      { event: "pr_closed", target: pr(4) },
    ]);
  });

  it("yields nothing for commands that act on nothing now", () => {
    for (const command of [
      "gh pr merge 1 --auto",
      "gh pr merge 1 --disable-auto",
      "gh pr comment 1 --edit-last -b x",
      "gh pr comment 1 --web",
      "gh pr view 1",
      "gh pr checks 1 --watch",
      "gh pr merge 1 --unknown-flag",
      "gh pr merge 1 2",
      "gh pr merge $PR",
      `gh pr merge "$(gh pr list --json number -q '.[0].number')"`,
      "echo gh pr merge 1",
      `git commit -m "gh pr merge 1"`,
      "bash -c 'gh pr merge 1'",
    ])
      expect(observed(command), command).toEqual([]);
  });

  it("reads Orin's four commands: gh api POSTs, a command inside if, and one behind timeout", () => {
    const review = (number: number, repository = "kimjh96/lervo") => [
      { event: "review_commented", target: pr(number, repository) },
    ];
    expect(observed("gh api repos/o/r/issues/908/comments -f body=done")).toEqual(
      review(908, "o/r"),
    );
    expect(observed("gh api repos/o/r/pulls/908/reviews -f event=COMMENT -f body=x")).toEqual(
      review(908, "o/r"),
    );
    expect(observed("if gh pr comment 908 -b done; then echo ok; fi")).toEqual(review(908));
    expect(observed("timeout 60 gh pr comment 908 -b done")).toEqual(review(908));
  });

  it("reads gh behind other runners and inside subshells and loops", () => {
    for (const command of [
      "nice -n 10 gh pr comment 908 -b x",
      "env -i GH_TOKEN=t gh pr comment 908 -b x",
      "timeout -s KILL --preserve-status 5m gh pr comment 908 -b x",
      "true && ( gh pr comment 908 -b x )",
      "while ! gh pr comment 908 -b x; do sleep 1; done",
      "gh api --method POST /repos/{owner}/{repo}/pulls/908/comments/12/replies -f body=x",
      "gh api -X post repos/kimjh96/lervo/pulls/908/comments --input body.json",
    ])
      expect(observed(command), command).toEqual([{ event: "review_commented", target: pr(908) }]);
  });

  it("reads no gh api call that posts nothing, and no runner it cannot follow", () => {
    for (const command of [
      "gh api repos/o/r/issues/908/comments",
      "gh api -X GET repos/o/r/pulls/908/reviews -f per_page=100",
      "gh api repos/o/r/issues/908/labels -f labels[]=x",
      "gh api $ENDPOINT -f body=x",
      "gh api repos/o/r/issues/908/comments --unknown -f body=x",
      "timeout $LIMIT gh pr comment 908 -b x",
      "env -C ../other gh pr comment 908 -b x",
      "nice --unknown gh pr comment 908 -b x",
    ])
      expect(observed(command), command).toEqual([]);
  });

  it("does not guess the repository after a directory change", () => {
    expect(observed("cd ../other && gh pr merge 7")).toEqual([]);
    expect(observed("cd ../other && gh pr merge 7 -R o/r")).toEqual([
      { event: "pr_merged", target: pr(7, "o/r") },
    ]);
    expect(observed("gh pr merge 7", { repository: null })).toEqual([]);
  });

  it("reads release tags a git push publishes by name", () => {
    const tag = (name: string) => ({ event: "tag_published", target: { kind: "tag", name } });
    expect(observed("git push origin v0.78.0")).toEqual([tag("v0.78.0")]);
    expect(observed("git push origin refs/tags/v0.78.0 main")).toEqual([tag("v0.78.0")]);
    expect(observed("git push -u origin +v1.0.0 tag v1.0.1 HEAD:refs/tags/v1.0.2")).toEqual([
      tag("v1.0.0"),
      tag("v1.0.1"),
      tag("v1.0.2"),
    ]);
    expect(observed("git -c core.askpass= push --no-verify origin v2.0.0")).toEqual([
      tag("v2.0.0"),
    ]);
  });

  it("yields no tag for pushes that publish none by name, or that it cannot place", () => {
    for (const command of [
      "git push origin main",
      "git push --tags",
      "git push --follow-tags origin main",
      "git push origin :refs/tags/v1.0.0",
      "git push --delete origin v1.0.0",
      "git push -n origin v1.0.0",
      "git push origin v$NEXT",
      "git push origin release-1",
      "git -C ../other push origin v1.0.0",
      "cd ../other && git push origin v1.0.0",
      "git tag v1.0.0",
    ])
      expect(observed(command), command).toEqual([]);
  });

  it("names the forge calls it cannot read exactly, which open an execution window", () => {
    const unread = (command: string) => unreadForgeCall(command, "kimjh96/lervo");
    for (const command of [
      "curl -X POST https://api.github.com/repos/o/r/issues/908/comments -d @body.json",
      "gh pr edit 908 --body x",
      "gh pr merge 908 --auto",
      "gh api graphql -f query=@mutation.graphql",
      "bash -c 'gh pr comment 908 -b x'",
      "python3 post.py https://api.github.com/repos/o/r/pulls/908/reviews",
      "$GH pr comment 908 -b x",
      'gh pr comment 908 -b "unclosed',
    ])
      expect(unread(command), command).toBe(true);
  });

  it("opens no window for calls it reads exactly, read-only ones included", () => {
    const unread = (command: string) => unreadForgeCall(command, "kimjh96/lervo");
    for (const command of [
      "gh pr checks 908 --watch",
      "gh pr view 908 --json state",
      "gh run watch 123",
      "gh api repos/o/r/pulls/908",
      "gh pr comment 908 -b done",
      "gh pr checks 908 --watch && gh pr merge 908 --squash",
      "git push origin main",
      "pnpm test",
      'echo "no forge here"',
    ])
      expect(unread(command), command).toBe(false);
  });
});
