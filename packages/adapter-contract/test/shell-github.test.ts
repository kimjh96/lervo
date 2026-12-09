import { describe, expect, it } from "vitest";

import { shellConsequentialActions } from "../src/shell-actions.js";
import { apiMerge, apiPostsReview, apiPullRequestTitle } from "../src/shell-github-api.js";
import { ghWritesOperands, pullRequestTitle } from "../src/shell-github.js";
import {
  shellCommandWords,
  shellExecution,
  shellGitHubReadsOnly,
  shellStatements,
} from "../src/shell.js";

const words = (command: string) => shellCommandWords(shellStatements(command)[0]!.words);
const calls = (command: string) => shellConsequentialActions(words(command));

describe("what a gh command sends to GitHub (ADR-0743)", () => {
  it("reads a review or comment posted through gh api, never a read or a removal", () => {
    for (const posted of [
      "gh api repos/o/r/pulls/12/reviews -f event=APPROVE",
      "gh api -X POST repos/o/r/pulls/12/comments -f body=x",
      "gh api repos/{owner}/{repo}/issues/12/comments -f body=x",
      "gh api --method PATCH repos/o/r/issues/comments/99 -f body=x",
      "gh api -XPUT repos/o/r/pulls/12/reviews/5/events -f event=COMMENT",
      "gh api /repos/o/r/pulls/comments/7/replies --field body=x",
      "gh api https://api.github.com/repos/o/r/pulls/12/reviews --input review.json",
      "gh api graphql -f query='mutation { addPullRequestReview(input: {}) { clientMutationId } }'",
      "gh api graphql -f query='mutation { addComment(input: {}) { clientMutationId } }'",
    ])
      expect({ posted, value: apiPostsReview(words(posted)) }).toEqual({ posted, value: true });
    for (const read of [
      "gh api repos/o/r/pulls/12/reviews",
      "gh api repos/o/r/issues/12/comments --jq '.[].body'",
      "gh api -X DELETE repos/o/r/issues/comments/99",
      "gh api -X GET repos/o/r/pulls/12/comments -f per_page=100",
      "gh api repos/o/r/issues/12/labels -f labels[]=bug",
      "gh api repos/o/r/pulls/12/merge -X PUT",
      "gh api graphql -f query='query { viewer { login } }'",
    ])
      expect({ read, value: apiPostsReview(words(read)) }).toEqual({ read, value: false });
  });

  it("classifies a posted review as a review that posts to GitHub, beside the merge it kept", () => {
    expect(calls("gh api repos/o/r/pulls/12/reviews -f event=APPROVE")).toEqual([
      { kind: "action", action: "review", githubPost: true },
    ]);
    expect(calls("gh pr review 12 --approve")).toEqual([
      { kind: "action", action: "review", githubPost: true },
    ]);
    expect(calls("gh pr comment 12 --body b")).toEqual([
      { kind: "action", action: "review", githubPost: true },
    ]);
    expect(calls("gh api repos/o/r/issues/12/comments")).toEqual([]);
    expect(apiMerge(words("gh api repos/o/r/pulls/12/merge -X PUT"))).toEqual({
      pullRequest: 12,
      repository: "o/r",
    });
    // A Lervo review is a review that stays in the Lervo record.
    expect(calls("lervo work done pli_1 --approve")).toEqual([
      { kind: "action", action: "review" },
    ]);
  });

  it("reads the title a pull request is created or edited with, the last one given", () => {
    expect(pullRequestTitle(words("gh pr create --title 'feat: add x' --body b"))).toBe(
      "feat: add x",
    );
    expect(pullRequestTitle(words("gh pr edit 12 -t 'Fix it'"))).toBe("Fix it");
    expect(pullRequestTitle(words("gh pr create --title=fix:x --title 'docs: y'"))).toBe("docs: y");
    expect(pullRequestTitle(words("gh pr create --body b"))).toBeNull();
    expect(pullRequestTitle(words("gh pr create --title"))).toBeNull();
    expect(pullRequestTitle(words("gh pr create -- --title 'Not read'"))).toBeNull();
    expect(calls("gh pr create --title 'Add x' --label release")).toEqual([
      { kind: "action", action: "pull_request", title: "Add x" },
      { kind: "action", action: "release" },
    ]);
    expect(calls("gh pr edit 12 --add-label docs")).toEqual([
      { kind: "action", action: "pull_request" },
    ]);
    expect(pullRequestTitle(words("gh pr create -t'feat: x'"))).toBe("feat: x");
    // A create without `--title` takes its title from commits or a prompt.
    expect(calls("gh pr create --fill")).toEqual([
      { kind: "action", action: "pull_request", titleUnknown: true },
    ]);
    expect(calls('gh pr create -t "$T"')).toEqual([
      { kind: "action", action: "pull_request", titleUnknown: true },
    ]);
    expect(calls("gh issue comment 12 -b x")).toEqual([
      { kind: "action", action: "review", githubPost: true },
    ]);
  });

  it("reads the title a gh api call sets on a pull request, or an issue that may be one", () => {
    const title = (command: string) => apiPullRequestTitle(words(command));
    expect(title("gh api -X PATCH repos/o/r/pulls/1 -f title='Bad title'")).toEqual({
      title: "Bad title",
    });
    expect(title("gh api repos/o/r/issues/1 --method=PATCH --raw-field=title=x")).toEqual({
      title: "x",
    });
    expect(title("gh api repos/o/r/pulls -ftitle=y -f head=b -f base=main")).toEqual({
      title: "y",
    });
    for (const unknown of [
      "gh api repos/o/r/pulls -f head=b -f base=main",
      "gh api -X PATCH repos/o/r/pulls/1 --input body.json",
      "gh api -X PATCH repos/o/r/pulls/1 -F title=@title.txt",
      "gh api -X PATCH repos/o/r/pulls/1 -f title=$T",
      "gh api graphql -f query='mutation { updatePullRequest(input: {}) { clientMutationId } }'",
    ])
      expect({ unknown, title: title(unknown) }).toEqual({
        unknown,
        title: { titleUnknown: true },
      });
    for (const none of [
      "gh api repos/o/r/pulls/1",
      "gh api -X DELETE repos/o/r/issues/1",
      "gh api repos/o/r/issues -f title=x",
      "gh api -X PATCH repos/o/r/pulls/1 -f body=x",
      "gh api -X PATCH repos/o/r/pulls/1/reviews/2 -f title=x",
      "gh api graphql -f query='query { viewer { login } }'",
    ])
      expect({ none, title: title(none) }).toEqual({ none, title: null });
    expect(calls("gh api -X PATCH repos/o/r/pulls/1 -f title=x")).toEqual([
      { kind: "action", action: "pull_request", title: "x" },
    ]);
  });
});

describe("the files a gh command's operands may name (ADR-0761)", () => {
  it("counts what a codespace's ssh or an extension may write, and no other of their commands", () => {
    for (const command of ["gh cs ssh -c x -- -E log", "gh ext exec n x", "gh codespace cp a b"])
      expect([command, ghWritesOperands(words(command))]).toEqual([command, true]);
    for (const command of ["gh cs stop -c x", "gh extension list", "gh codespace view -c x"])
      expect([command, ghWritesOperands(words(command))]).toEqual([command, false]);
  });
});

describe("gh options written before a subcommand (pli_0ee585b6)", () => {
  const actions = (command: string) =>
    shellExecution(command).statements.flatMap((statement) =>
      shellConsequentialActions(statement.words),
    );
  const hidden = (command: string) => shellExecution(command).hidden.length > 0;

  it("reads the subcommand past a repository or host option, as gh does", () => {
    for (const command of [
      "gh pr -R o/r review 1 --approve",
      "gh pr --repo o/r review 1",
      "gh pr --repo=o/r review 1",
      "gh pr -Ro/r review 1",
      "gh -R o/r pr review 1",
      "gh pr --hostname h -R o/r review 1",
      "sh -c 'gh pr -R o/r review 1'",
    ])
      expect({ command, review: actions(command).some((a) => a.action === "review") }).toEqual({
        command,
        review: true,
      });
    for (const command of ["gh pr -R o/r merge 1", "gh --repo o/r pr merge 1"])
      expect({ command, actions: actions(command) }).toEqual({
        command,
        actions: [{ kind: "action", action: "merge", pullRequest: 1, repository: "o/r" }],
      });
    expect(shellGitHubReadsOnly("gh pr -R o/r view 1")).toBe(true);
    expect(shellGitHubReadsOnly("gh pr -R o/r review 1")).toBe(false);
  });

  it("reads a codespace's ssh past --help=false as a command it cannot read", () => {
    for (const command of [
      "gh cs --help=false ssh",
      "gh codespace --help=false ssh -c x",
      // An extension reads its own options: Lervo reads none of its words.
      "gh my-extension --flag x",
    ])
      expect({ command, unread: shellExecution(command).unread.length > 0 }).toEqual({
        command,
        unread: true,
      });
    expect(hidden("gh my-extension --flag x")).toBe(false);
  });

  it("hides a command an option of unknown shape stands before", () => {
    for (const command of [
      "gh pr --foo review 1",
      "gh --foo pr review 1",
      "gh pr -- review",
      "gh -x pr review 1",
    ])
      expect({ command, hidden: hidden(command) }).toEqual({ command, hidden: true });
    for (const command of [
      "gh api -X GET repos/o/r",
      "gh --version",
      "gh pr --help",
      "gh pr view 1 --json title",
      "gh pr -R o/r view 1",
      "gh --repo o/r pr list",
      "gh status --org o",
      "gh browse --no-browser 12",
    ])
      expect({ command, hidden: hidden(command) }).toEqual({ command, hidden: false });
  });
});
