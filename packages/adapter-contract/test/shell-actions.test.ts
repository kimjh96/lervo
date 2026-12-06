import { describe, expect, it } from "vitest";

import { shellConsequentialActions } from "../src/shell-actions.js";
import { shellCommandWords, shellStatements } from "../src/shell.js";

/** The actions each statement of `command` runs, as the provider adapters read them. */
const actions = (command: string) =>
  shellStatements(command).flatMap(({ words }) =>
    shellConsequentialActions(shellCommandWords(words)).map((call) => call.action),
  );

describe("shell consequential actions (ADR-0729)", () => {
  it("keeps the actions it already found", () => {
    expect(actions("git commit -m x")).toEqual(["commit"]);
    expect(actions("git -C repo push origin main")).toEqual(["push"]);
    expect(actions("gh pr merge 12 --merge")).toEqual(["merge"]);
    expect(actions("lervo assignment claim --path a")).toEqual(["claim"]);
  });

  it("finds each command ADR-0729 lists for the new actions", () => {
    expect(actions("gh pr create --title t --body b")).toEqual(["pull_request"]);
    expect(actions("gh pr edit 12 --title t")).toEqual(["pull_request"]);
    expect(actions("gh pr review 12 --approve")).toEqual(["review"]);
    expect(actions("gh pr comment 12 --body b")).toEqual(["review"]);
    expect(actions("lervo work done pli_1 --approve")).toEqual(["review"]);
    expect(actions("lervo work done pli_1 --problem 'finding'")).toEqual(["review"]);
    expect(actions("lervo work done pli_1 --problem=finding")).toEqual(["review"]);
    expect(actions("gh release create v1.2.3")).toEqual(["release"]);
    expect(actions("gh workflow run release-cli.yml")).toEqual(["release"]);
    expect(actions("gh workflow run -R o/r .github/workflows/cli-release.yml")).toEqual([
      "release",
    ]);
    // `--json` takes no value, so the workflow after it is still read (Bora, review of #1234).
    expect(actions("gh workflow run --json release-preparation.yml")).toEqual(["release"]);
    expect(actions("git tag v1.2.3")).toEqual(["release"]);
    expect(actions("git tag -a v1.2.3 -m 'notes'")).toEqual(["release"]);
    expect(actions("lervo work assign --to agt_1 --title t --done-when d")).toEqual(["assign"]);
    expect(actions("lervo work ask pli_1 --text q")).toEqual(["assign"]);
    expect(actions("lervo work return pli_1 --text a")).toEqual(["assign"]);
    expect(actions("lervo workspace start --title t --done-when d")).toEqual(["assign"]);
  });

  it("finds a pull request that adds the release label as both actions", () => {
    expect(actions("gh pr edit 12 --add-label release")).toEqual(["pull_request", "release"]);
    expect(actions("gh pr create --label release --title t")).toEqual(["pull_request", "release"]);
    expect(actions("gh pr create -l release --title t")).toEqual(["pull_request", "release"]);
    expect(actions("gh pr create --label=docs,release")).toEqual(["pull_request", "release"]);
    expect(actions("gh pr create --label docs")).toEqual(["pull_request"]);
    expect(actions("gh pr edit 12 --remove-label release")).toEqual(["pull_request"]);
  });

  it("finds none in look-alikes", () => {
    for (const command of [
      "gh pr view 12",
      "gh pr list",
      "gh pr checks 12",
      "lervo work done pli_1",
      "lervo work done pli_1 --commit abc",
      "lervo work list",
      "git tag",
      "git tag -l",
      "git tag --list 'v*'",
      "git tag -d v1",
      "git tag --contains HEAD",
      "pnpm release:attestation:prepare",
      "pnpm release:completion:check --base main",
      "gh workflow run ci.yml",
      "gh workflow view release-cli.yml",
      "gh release view v1",
      "lervo workspace list",
    ])
      expect(actions(command), command).toEqual([]);
  });
});
