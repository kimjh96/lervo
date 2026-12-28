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
  "migrate knowledge --accept-layout",
  "migrate knowledge --decline-layout=x",
  "migrate knowledge --approve-item x",
  "migrate knowledge --bogus",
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
  "knowledge canonicalization review",
  "knowledge convergence",
  "knowledge convergence bogus",
  "knowledge convergence status x",
  "knowledge convergence delegation scope-response",
  "knowledge convergence delegation seed x",
  "knowledge convergence doctor x",
  "knowledge convergence owner",
  "knowledge convergence owner bogus",
  "knowledge convergence owner status x",
  "knowledge convergence provider-probe",
  "knowledge convergence provider-probe --bogus",
  "knowledge duties",
  "knowledge duties start x y",
  "knowledge revert",
  "knowledge rules violations --since x",
  "knowledge web",
  "knowledge worker",
  "knowledge worker --once",
  "knowledge worker --provider claude",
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
];

describe("a wrong command line (ADR-1032)", () => {
  it.each(wrongLines)("lervo %s prints its code, then the usage", async (line) => {
    const { exit, stderr } = await run(line);
    expect(exit).toBe(1);
    const [first, ...usage] = stderr.split("\n");
    expect(first).toMatch(/^[A-Za-z]+(?:_[A-Za-z]+)+: \S/u);
    expect(usage.join("\n")).toMatch(
      new RegExp(`^(?:Usage:)? *lervo ${line.split(" ")[0]!} `, "mu"),
    );
  });

  it.each([
    "organization bogus --json",
    "knowledge convergence bogus --json",
    "knowledge convergence delegation scope-response --json",
    "knowledge convergence delegation seed x --json",
    "knowledge convergence doctor x --json",
    "knowledge convergence owner --json",
    "knowledge convergence provider-probe --json",
    "migrate knowledge --accept-layout --json",
    "migrate knowledge --approve-item x --json",
  ])("gives JSON callers of lervo %s the code alone, without the usage", async (line) => {
    const { exit, stdout, stderr } = await run(line);
    expect(exit).toBe(1);
    expect(stderr).toBe("");
    expect(JSON.parse(stdout)).toMatchObject({ error: { code: "command_arguments_invalid" } });
  });

  it("gives JSON callers of lervo migrate knowledge an unknown option's own code", async () => {
    const { exit, stdout, stderr } = await run("migrate knowledge --bogus --json");
    expect(exit).toBe(1);
    expect(stderr).toBe("");
    expect(JSON.parse(stdout)).toMatchObject({ error: { code: "ERR_PARSE_ARGS_UNKNOWN_OPTION" } });
  });
});

describe("a right command line that fails on the repository's state (ADR-1032)", () => {
  it.each([
    "plan add --title x",
    "plan done pli_aaaaaaaaaaaaaaaaaaaaaaaa --reason x",
    "organization inspect",
    "knowledge convergence owner release",
    "knowledge convergence provider-probe --provider claude",
    "knowledge convergence status",
    "knowledge freshness confirm none.md",
  ])("lervo %s prints its code without the usage", async (line) => {
    const { exit, stderr } = await run(line);
    expect(exit).toBe(1);
    expect(stderr).toMatch(/^[A-Za-z]+(?:_[A-Za-z]+)+: \S/u);
    expect(stderr).not.toMatch(/^ *lervo /mu);
  });
});
