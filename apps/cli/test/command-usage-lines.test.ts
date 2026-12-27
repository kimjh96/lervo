import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runCli } from "../src/main.js";

let root: string;

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "lervo-usage-lines-")));
  execFileSync("git", ["init", "-q"], { cwd: root });
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

async function run(line: string): Promise<{ exit: number; stdout: string; stderr: string }> {
  let stdout = "";
  let stderr = "";
  const exit = await runCli(line.split(" "), {
    cwd: root,
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    stdin: async () => "",
  });
  return { exit, stdout, stderr };
}

/** Each is refused for its words alone, before the command reads any state. */
const wrongLines = [
  "agent context",
  "agent context bogus",
  "agent context inspect",
  "agent context handoff",
  "agent context promote",
  "agent heartbeat",
  "agent inspect",
  "agent mandate",
  "agent mandate bogus",
  "agent mandate install",
  "agent mandate install --write",
  "agent mandate revoke",
  "agent hire",
  "assignment bogus",
  "role add",
  "role add --write",
  "role edit",
  "role remove",
  "capability install",
  "capability install --from x --scope bad",
  "knowledge freshness",
  "knowledge freshness bogus",
  "knowledge freshness apply",
  "knowledge freshness confirm",
  "knowledge freshness revert",
  "knowledge freshness status x",
  "knowledge freshness suspects x",
  "knowledge instruction intake",
  "knowledge instruction intake --provider claude",
  "knowledge instruction status a b",
  "knowledge instruction retire",
  "knowledge instruction retire rule_x --provider other",
  "knowledge instruction withdraw",
  "knowledge instruction capture --reopen x",
  "knowledge instruction capture --dismiss x",
  "organization",
  "organization bogus",
  "organization inspect --write",
  "organization bind-team",
  "organization bind-team --kind central --write",
  "organization set-team-kind",
  "plan bogus",
  "knowledge canonicalization",
  "knowledge canonicalization bogus",
  "knowledge canonicalization reopen",
  "knowledge duties",
  "knowledge duties start x y",
  "knowledge revert",
  "knowledge rules violations --since x",
  "knowledge web",
  "knowledge web suspects",
  "repository register",
  "repository resolve",
  "research",
  "research verify",
  "workstream start",
  "workstream start --actor other",
  "workstream start --actor agent",
  "workstream start --provider claude",
  "workstream start --apply x --apply-now",
  "workstream update",
  "agent memory record",
  "capability authorize-skill",
  "knowledge canonicalization review",
  "knowledge decisions bogus",
  "knowledge decisions keep",
  "knowledge rules report --day x",
  "knowledge proposal",
  "knowledge store",
  "plan add",
  "plan done",
  "search plan rollback",
  "work assign",
  "workspace start",
  "workstream",
  "work assign --title t",
  "work return",
  "work drop",
  "work wait",
  "workspace start --repository p --mode bad",
  "workspace open",
  "agent memory record --kind bad",
  "agent memory recall",
  "knowledge rules report --bogus",
  "knowledge rules answer",
  "knowledge rules derive",
  "knowledge decisions --bogus",
  "knowledge proposal bogus",
  "knowledge store bogus",
  "knowledge store plan --bogus",
  "search a --limit x",
  "project",
  "trace --page-size x",
  "trace --page-size 0",
];

describe("a wrong command line (ADR-1032)", () => {
  it.each(wrongLines)("lervo %s prints its code, then the usage", async (line) => {
    const { exit, stderr } = await run(line);
    expect(exit).toBe(1);
    const [first, ...usage] = stderr.split("\n");
    expect(first).toMatch(/^[A-Za-z]+(?:_[A-Za-z]+)+: \S/u);
    expect(usage.join("\n")).toMatch(new RegExp(`^ *lervo ${line.split(" ")[0]!} `, "mu"));
  });

  it("gives JSON callers the code alone, without the usage", async () => {
    const { exit, stdout, stderr } = await run("organization bogus --json");
    expect(exit).toBe(1);
    expect(stderr).toBe("");
    expect(JSON.parse(stdout)).toMatchObject({ error: { code: "command_arguments_invalid" } });
  });
});

describe("a right command line that fails on the repository's state (ADR-1032)", () => {
  it.each([
    "plan add --title x",
    "plan done pli_aaaaaaaaaaaaaaaaaaaaaaaa --reason x",
    "organization inspect",
    "knowledge freshness confirm none.md",
    // Without an argument these mean the last run, this agent's memory, and this turn's work.
    "trace",
    "agent memory show",
    "work done --learned none",
  ])("lervo %s prints its code without the usage", async (line) => {
    const { exit, stderr } = await run(line);
    expect(exit).toBe(1);
    expect(stderr).toMatch(/^[A-Za-z]+(?:_[A-Za-z]+)+: \S/u);
    expect(stderr).not.toMatch(/^ *lervo /mu);
  });
});
