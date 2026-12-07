import { describe, expect, it } from "vitest";

import { shellConsequentialActions } from "../src/shell-actions.js";
import { apiMerge, apiPostsReview, pullRequestTitle } from "../src/shell-github.js";
import { shellCommandWords, shellStatements } from "../src/shell.js";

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
  });
});
