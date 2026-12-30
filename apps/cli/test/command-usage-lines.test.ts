import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { runCli } from "../src/main.js";

let root: string;

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "lervo-usage-lines-")));
  execFileSync("git", ["init", "-q"], { cwd: root });
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

async function run(
  line: string,
  stdin: () => Promise<string> = async () => "",
): Promise<{ exit: number; stdout: string; stderr: string }> {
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
    stdin,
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
  "knowledge freshness suspects --background x",
  "knowledge freshness confirm --background",
  "knowledge freshness confirm --background docs/a.md",
  "knowledge freshness status --background",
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
  "knowledge rules breaks --bogus",
  "knowledge decisions --bogus",
  "knowledge proposal bogus",
  "knowledge store bogus",
  "knowledge store plan --bogus",
  "search a --limit x",
  "project",
  "trace --page-size x",
  "trace --page-size 0",
];

const AGENT = "agt_0123456789abcdef01234567";
const PROPOSAL = "kpr_0123456789abcdef01234567";
const PLAN_ITEM = "pli_0123456789abcdef01234567";

/** Each holds one fault and nothing else wrong, so only the check of that fault can refuse it. */
const singleFaults: readonly (readonly [line: string, sentence: string])[] = [
  ["search a --limit 51", "--limit is a whole number from 1 to 50."],
  ["knowledge store status --backup", "--plan is required."],
  ["knowledge store status --check bad", "Only knowledge store verify takes --check."],
  [
    "knowledge store verify --plan p --check bad",
    "--check takes <check-id>=passed|failed, not bad.",
  ],
  ["knowledge proposal list x", "Use list, apply <id>, or decline <id> --reason <code>."],
  [
    `knowledge proposal decline ${PROPOSAL}`,
    "--reason is one of out_of_scope, incorrect, superseded.",
  ],
  [
    "knowledge canonicalization status a b",
    "Canonicalization status accepts at most one candidate ID.",
  ],
  [`plan supersede ${PLAN_ITEM} --reason x`, "plan supersede takes --by <item-id>."],
  ["plan list x", "plan list takes no item id."],
  ["agent memory record --kind bad --subject s --text t", "--kind is one of "],
  [
    `workspace start --repository p --started-by ${AGENT} --done-when d --parent bad`,
    "--parent takes the ID of work.",
  ],
  ["work list -- true", "list takes no program after --."],
];

describe("a wrong command line (ADR-1032)", () => {
  it.each(singleFaults)("lervo %s is refused for its one fault", async (line, sentence) => {
    const { exit, stderr } = await run(line);
    expect(exit).toBe(1);
    const [first, ...usage] = stderr.split("\n");
    expect(first).toContain(`: ${sentence}`);
    expect(usage.join("\n")).toMatch(new RegExp(`^ *lervo ${line.split(" ")[0]!} `, "mu"));
  });

  it("is refused before the instruction on stdin is read", async () => {
    const stdin = vi.fn(async () => "");
    const { exit } = await run("workspace start --repository p --mode bad", stdin);
    expect(exit).toBe(1);
    expect(stdin).not.toHaveBeenCalled();
  });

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
    // Without an argument these mean the last run, this agent's memory, and this turn's work.
    "trace",
    "agent memory show",
    "work done --learned none",
    // The largest limit, and the store actions that take no plan.
    "search a --limit 50",
    "knowledge store status",
    "knowledge store apply",
  ])("lervo %s prints its code without the usage", async (line) => {
    const { exit, stderr } = await run(line);
    expect(exit).toBe(1);
    expect(stderr).toMatch(/^[A-Za-z]+(?:_[A-Za-z]+)+: \S/u);
    expect(stderr).not.toMatch(/^ *lervo /mu);
  });

  it.each(["knowledge proposal list", "knowledge proposal bogus", "knowledge proposal --bogus"])(
    "lervo %s names the same code in text and to a JSON caller",
    async (line) => {
      const text = await run(line);
      const json = await run(`${line} --json`);
      expect([text.exit, json.exit]).toEqual([1, 1]);
      const { error } = JSON.parse(json.stderr) as { error: string };
      expect(text.stderr.startsWith(`${error}: `)).toBe(true);
    },
  );
});
