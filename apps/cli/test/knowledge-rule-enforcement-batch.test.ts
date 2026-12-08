import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import { sha256 } from "@lervo/repository-knowledge";
import { readDeliverableKnowledgeRules } from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runKnowledgeRuleEnforcement } from "../src/knowledge-rule-enforcement-command.js";
import {
  EnforcementUsageError,
  parseEnforcementProfiles,
  readEnforcementProfiles,
} from "../src/knowledge-rule-enforcement-input.js";
import type { TerminalConfirmation } from "../src/terminal-confirmation.js";
import {
  migrateRulesToStore,
  STORE_COMMAND_RULE_ID as first,
  storeCommandIo as io,
  storeCommandRepository,
} from "./knowledge-store-command-fixture.js";

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
let stateDirectory = "";
beforeEach(async () => {
  stateDirectory = await mkdtemp(resolve(tmpdir(), "lervo-rule-enforcement-batch-"));
  roots.push(stateDirectory);
  process.env.LERVO_USER_STATE_DIRECTORY = stateDirectory;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const rule = (title: string) =>
  `---\nlervo:\n  durableInstruction:\n    ruleId: x\n---\n\n# ${title}\n\nThe rule's body.\n`;
const second = `rule_${"b".repeat(24)}`;
const noTerminal: TerminalConfirmation = async () => null;
const evidence = sha256("owner turn that decided where both rules are checked");

async function migrated(): Promise<string> {
  const root = await storeCommandRepository(roots, rule("Keep the ADE's motion calm"));
  await migrateRulesToStore(
    root,
    new Map([
      [first, rule("Keep the ADE's motion calm")],
      [second, rule("Write pull request titles as Conventional Commits")],
    ]),
    stateDirectory,
  );
  return root;
}

async function run(root: string, args: string[]) {
  const output = io(root);
  const status = await runKnowledgeRuleEnforcement(args, output.value, noTerminal);
  return { status, stdout: output.stdout.join(""), stderr: output.stderr.join("") };
}

async function deliverable(root: string) {
  const storage = await openKnowledgeStoreStorage(root, { home: stateDirectory });
  try {
    return await readDeliverableKnowledgeRules(storage, root);
  } finally {
    await storage.close();
  }
}

async function profilesFile(root: string, rules: unknown[]): Promise<string> {
  const path = resolve(root, "enforcement.json");
  await writeFile(path, JSON.stringify({ rules }));
  return path;
}

describe("lervo knowledge rules enforcement set --from (ADR-0743)", () => {
  it("stores every rule's profile in one store version, and the same file again stores none", async () => {
    const root = await migrated();
    const before = await deliverable(root);
    const from = await profilesFile(root, [
      { ruleId: first, points: ["ci=pnpm ade:check", "review"] },
      {
        ruleId: second,
        points: ["tool_call=deny pull_request_title", "ci=title job"],
        noMechanism: ["review"],
      },
    ]);

    const stored = await run(root, ["set", "--from", from, "--evidence", evidence, "--json"]);
    expect(stored.status, stored.stderr).toBe(0);
    const result = JSON.parse(stored.stdout);
    expect(result).toMatchObject({
      version: before.version + 1,
      unchanged: [],
      stored: [
        { ruleId: first, enforcement: { by: "lervo", evidenceRefs: [evidence] } },
        { ruleId: second, enforcement: { noMechanism: ["review"] } },
      ],
    });
    // One version and one delivery-set change carry both profiles, so a session acknowledges once.
    const after = await deliverable(root);
    expect(after.version).toBe(before.version + 1);
    expect(after.deliverySetDigest).not.toBe(before.deliverySetDigest);
    expect(Object.fromEntries(after.rules.map((held) => [held.ruleId, held.enforcement]))).toEqual({
      [first]: expect.objectContaining({
        points: [
          { point: "ci", check: "pnpm ade:check" },
          { point: "review", check: "" },
        ],
      }),
      [second]: expect.objectContaining({
        points: [
          { point: "ci", check: "title job" },
          { point: "tool_call", check: "deny pull_request_title" },
        ],
      }),
    });

    const again = await run(root, ["set", "--from", from, "--evidence", evidence]);
    expect(again.status, again.stderr).toBe(0);
    expect(again.stdout).toBe(
      "Every rule already has this enforcement profile; nothing was stored.\n",
    );
    expect((await deliverable(root)).version).toBe(after.version);

    // Changing one rule stores only that rule and names the one already held; it leaves out the
    // rule's denial, so it says it drops it.
    const changed = await profilesFile(root, [
      { ruleId: first, points: ["ci=pnpm ade:check", "review"] },
      { ruleId: second, none: "policy", dropDenials: true },
    ]);
    const one = await run(root, ["set", "--from", changed, "--evidence", evidence]);
    expect(one.stdout).toContain(
      `Stored where 1 owner rule is enforced at knowledge version ${after.version + 1}:`,
    );
    expect(one.stdout).toContain(`Already held, so not stored again: ${first}\n`);
  });

  it("refuses the whole file, storing nothing, when any entry is wrong", async () => {
    const root = await migrated();
    const before = await deliverable(root);
    const refusals: [unknown[], string][] = [
      [
        [
          { ruleId: first, points: ["review"] },
          { ruleId: second, points: ["somewhere"] },
        ],
        "--point takes one of",
      ],
      [
        [
          { ruleId: first, points: ["review"] },
          { ruleId: first, none: "policy" },
        ],
        `Rule ${first} is named twice`,
      ],
      [
        [
          { ruleId: first, points: ["review"] },
          { ruleId: `rule_${"c".repeat(24)}`, points: ["review"] },
        ],
        `rule_${"c".repeat(24)}`,
      ],
    ];
    for (const [rules, reason] of refusals) {
      const refused = await run(root, [
        "set",
        "--from",
        await profilesFile(root, rules),
        "--evidence",
        evidence,
      ]);
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain(reason);
    }
    const from = await profilesFile(root, [{ ruleId: first, points: ["review"] }]);
    for (const extra of [
      ["--point", "review"],
      ["--no-mechanism", "ci"],
      ["--none", "policy"],
      ["--drop-denial"],
    ]) {
      const mixed = await run(root, ["set", "--from", from, ...extra, "--evidence", evidence]);
      expect(mixed.status, extra.join(" ")).toBe(1);
      expect(mixed.stderr).toContain(
        "give no rule ID, --point, --no-mechanism, --none, or --drop-denial with it",
      );
    }
    const named = await run(root, ["set", first, "--from", from, "--evidence", evidence]);
    expect(named.status).toBe(1);

    const after = await deliverable(root);
    expect(after.version).toBe(before.version);
    expect(after.rules.every((held) => held.enforcement === undefined)).toBe(true);
  });

  it("never drops a denial a file leaves out, and refuses a call or move point with no check (pli_df9187ad)", async () => {
    const root = await migrated();
    const denied = await profilesFile(root, [
      { ruleId: first, points: ["review"] },
      { ruleId: second, points: ["tool_call=deny pull_request_title", "ci=title job"] },
    ]);
    expect((await run(root, ["set", "--from", denied, "--evidence", evidence])).status).toBe(0);
    const before = await deliverable(root);
    const refusals: [unknown[], string][] = [
      // The 2026-12-07 batch named the point without its check, so the denial was never stored.
      [
        [{ ruleId: second, points: ["tool_call", "ci=title job"] }],
        `Rule ${second}'s enforcement profile was not stored: point tool_call names no check`,
      ],
      [
        [
          {
            ruleId: second,
            points: ["tool_call=titles are read by the turn judge", "ci=title job"],
          },
        ],
        "it leaves out tool_call: deny pull_request_title, which the rule's profile denies now",
      ],
      [[{ ruleId: second, none: "policy" }], "it leaves out tool_call: deny pull_request_title"],
      [
        [
          { ruleId: first, points: ["review", "work_record"] },
          { ruleId: second, points: ["tool_call=deny pull_request_title", "ci=title job"] },
        ],
        `Rule ${first}'s enforcement profile was not stored: point work_record names no denial`,
      ],
      [
        [{ ruleId: first, points: ["work_record=a move that gives Codex work"] }],
        "point work_record names no denial",
      ],
    ];
    for (const [rules, reason] of refusals) {
      const refused = await run(root, [
        "set",
        "--from",
        await profilesFile(root, rules),
        "--evidence",
        evidence,
      ]);
      expect(refused.status, JSON.stringify(rules)).toBe(1);
      expect(refused.stderr).toContain(reason);
    }
    // One rule's own `set` is held to the same: it drops a denial only with --drop-denial.
    const one = ["set", second, "--point", "ci=title job", "--evidence", evidence];
    const kept = await run(root, one);
    expect(kept.status).toBe(1);
    expect(kept.stderr).toContain("it leaves out tool_call: deny pull_request_title");
    expect((await deliverable(root)).version).toBe(before.version);

    // A denial named again, beside a new check, keeps it; --drop-denial drops it on purpose.
    const moved = await profilesFile(root, [
      {
        ruleId: first,
        points: ["review", "work_record=deny codex_implementation"],
      },
      {
        ruleId: second,
        points: ["ci=title job", "tool_call=deny pull_request_title", "turn_words"],
      },
    ]);
    expect((await run(root, ["set", "--from", moved, "--evidence", evidence])).status).toBe(0);
    const dropped = await run(root, [...one, "--drop-denial"]);
    expect(dropped.status, dropped.stderr).toBe(0);
    const held = new Map(
      (await deliverable(root)).rules.map((rule) => [rule.ruleId, rule.enforcement?.points]),
    );
    expect(held.get(first)).toEqual([
      { point: "review", check: "" },
      { point: "work_record", check: "deny codex_implementation" },
    ]);
    expect(held.get(second)).toEqual([{ point: "ci", check: "title job" }]);
  });

  it("reads a --from path only when it is a file within 256 KiB", async () => {
    const refused = async (path: string, reason: string) => {
      const read = readEnforcementProfiles(path);
      await expect(read).rejects.toThrow(EnforcementUsageError);
      await expect(read).rejects.toThrow(reason);
    };
    await refused(stateDirectory, "is not a file");
    await refused(resolve(stateDirectory, "absent.json"), "is not a file");
    const padded = resolve(stateDirectory, "padded.json");
    const rules = [{ ruleId: first, points: ["review"] }];
    await writeFile(padded, JSON.stringify({ rules, pad: "x".repeat(256 * 1024) }));
    await refused(padded, "is over 262144 bytes");
    const within = resolve(stateDirectory, "within.json");
    await writeFile(within, JSON.stringify({ rules }));
    expect(await readEnforcementProfiles(within)).toEqual(
      parseEnforcementProfiles(JSON.stringify({ rules })),
    );
  });

  it("reads a profile file only in its one shape", () => {
    expect(
      parseEnforcementProfiles(
        JSON.stringify({ rules: [{ ruleId: first, none: "permission", noMechanism: ["ci"] }] }),
      ),
    ).toEqual([{ ruleId: first, points: [], none: "permission", noMechanism: ["ci"] }]);
    const wrong: [string, string][] = [
      ["not json", "not JSON"],
      ["[]", "one or more rules"],
      ['{"rules":[]}', "one or more rules"],
      ['{"rules":[1]}', "rules[0] is not an object"],
      [`{"rules":[{"ruleId":"${first}","point":["review"]}]}`, "fields no profile has: point"],
      ['{"rules":[{"points":["review"]}]}', "rules[0] names no ruleId"],
      [`{"rules":[{"ruleId":"${first}","points":"review"}]}`, "points is a list of strings"],
      [`{"rules":[{"ruleId":"${first}","none":3}]}`, "none is a reason"],
      [
        `{"rules":[{"ruleId":"${first}","none":"policy","dropDenials":"yes"}]}`,
        "dropDenials is true or false",
      ],
      [`{"rules":[{"ruleId":"${first}"}]}`, `Give rule ${first}'s points`],
      [
        `{"rules":[{"ruleId":"${first}","points":["review"],"none":"policy"}]}`,
        `Give rule ${first}'s points`,
      ],
    ];
    for (const [text, reason] of wrong) {
      expect(() => parseEnforcementProfiles(text), text).toThrow(EnforcementUsageError);
      expect(() => parseEnforcementProfiles(text), text).toThrow(reason);
    }
  });
});
