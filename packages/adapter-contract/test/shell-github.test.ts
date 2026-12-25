import { describe, expect, it } from "vitest";

import { shellConsequentialActions } from "../src/shell-actions.js";
import { apiMerge } from "../src/shell-github.js";
import { shellCommandWords, shellStatements } from "../src/shell.js";

const words = (command: string) => shellCommandWords(shellStatements(command)[0]!.words);
const calls = (command: string) => shellConsequentialActions(words(command));

describe("which rules a gh command brings before it runs (ADR-0729, ADR-0808)", () => {
  it("brings the review rules to a review or comment, and to a Lervo verdict", () => {
    expect(calls("gh pr review 12 --approve")).toEqual([{ kind: "action", action: "review" }]);
    expect(calls("gh pr comment 12 --body b")).toEqual([{ kind: "action", action: "review" }]);
    expect(calls("gh issue comment 12 -b x")).toEqual([{ kind: "action", action: "review" }]);
    expect(calls("lervo work done pli_1 --approve")).toEqual([
      { kind: "action", action: "review" },
    ]);
  });

  it("brings the pull request rules to a create or edit, and reads no title", () => {
    expect(calls("gh pr create --title 'Add x' --label release")).toEqual([
      { kind: "action", action: "pull_request" },
      { kind: "action", action: "release" },
    ]);
    expect(calls("gh pr create --fill")).toEqual([{ kind: "action", action: "pull_request" }]);
    expect(calls("gh pr edit 12 --add-label docs")).toEqual([
      { kind: "action", action: "pull_request" },
    ]);
  });

  it("models no gh api endpoint but a merge: the turn judgment reads the call itself", () => {
    for (const unread of [
      "gh api repos/o/r/pulls/12/reviews -f event=APPROVE",
      "gh api -X PATCH repos/o/r/pulls/1 -f title='Bad title'",
      "gh api graphql -f query='mutation { addPullRequestReview(input: {}) { clientMutationId } }'",
    ])
      expect({ unread, calls: calls(unread) }).toEqual({ unread, calls: [] });
    expect(calls("gh api repos/o/r/pulls/12/merge -X PUT")).toEqual([
      { kind: "action", action: "merge", pullRequest: 12, repository: "o/r" },
    ]);
    expect(apiMerge(words("gh api repos/o/r/pulls/12/merge"))).toBeNull();
  });
});
