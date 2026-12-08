import { describe, expect, it } from "vitest";

import { shellGitHubReadsOnly } from "../src/shell-github-reads.js";

describe("shellGitHubReadsOnly (ADR-0761)", () => {
  it("reads a gh read and a GET with gh api, alone or through a text filter, as reads only", () => {
    for (const command of [
      "gh api repos/o/r/issues/7/comments --jq '.[].html_url'",
      "gh pr view 7 --json comments --jq '.comments[-1].url'",
      "gh pr view 7 --json comments | jq -r '.comments[-1].url' | tail -1",
      "gh api --method GET repos/o/r/pulls/7/reviews | grep html_url | head -1",
      "gh issue list --state open",
      "gh pr checks 7; gh run list --limit 3",
      "gh search issues 'denial'",
    ])
      expect(shellGitHubReadsOnly(command), command).toBe(true);
  });

  it("reads a post, an edit, a program other than a filter, or code Lervo cannot read as more", () => {
    for (const command of [
      "gh pr comment 7 --body x",
      "gh pr review 7 --approve",
      "gh api repos/o/r/issues/7/comments -f body=x --jq .html_url",
      "gh api -X POST repos/o/r/issues/7/comments --jq .html_url",
      "gh api graphql -f query='{ viewer { login } }'",
      'gh api "repos/o/r/issues/$N/comments"',
      "gh pr edit 7 --title x",
      "gh run rerun 1",
      "gh pr view 7; bash ./post.sh",
      "gh pr view 7 | sed -n 1p",
      "bash ./post.sh",
      "jq . out.json",
      "gh pr view 7 | bash",
      "python3 -c \"import os; os.system('gh pr comment 7 -b x')\"",
      "",
    ])
      expect(shellGitHubReadsOnly(command), command).toBe(false);
  });
});
