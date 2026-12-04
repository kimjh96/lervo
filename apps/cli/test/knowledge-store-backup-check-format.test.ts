import { describe, expect, it } from "vitest";

import { formatKnowledgeStoreBackupCheck } from "../src/knowledge-store-migration-format.js";

const rule = (ruleId: string, text: "unchanged" | "changed" | "removed", state: string | null) => ({
  ruleId,
  path: `docs/instructions/generated/${ruleId}.md`,
  title: null,
  text,
  state: state as never,
});

describe("lervo knowledge store status --backup output (ADR-0708)", () => {
  it("names each file that is not whole and each rule to restore, with its command", () => {
    const text = formatKnowledgeStoreBackupCheck({
      planId: "kmp_x",
      directory: "/state/knowledge/prj_x/backups/kmp_x",
      manifestPresent: true,
      files: [
        { path: "a.md", contentHash: "sha256:a", state: "ok" },
        { path: "b.md", contentHash: "sha256:b", state: "changed" },
      ],
      rules: [
        rule("rule_a", "unchanged", "active"),
        rule("rule_b", "unchanged", "retired"),
        rule("rule_c", "removed", null),
      ],
    });
    expect(text).toContain("1 of 2 file(s) whole");
    expect(text).toContain("FAILED changed: b.md");
    expect(text).toContain("1 of 3 moved owner rule(s) unchanged and active");
    expect(text).toContain("lervo knowledge rules restore rule_b");
    expect(text).not.toContain("rule_b --text-from-backup");
    expect(text).toContain(
      "removed from the store: rule_c (backed up at files/docs/instructions/generated/rule_c.md)",
    );
  });

  it("fails a backup without its manifest", () => {
    expect(
      formatKnowledgeStoreBackupCheck({
        planId: "kmp_x",
        directory: "/d",
        manifestPresent: false,
        files: [],
        rules: [],
      }),
    ).toContain("FAILED: the backup has no readable manifest");
  });
});

describe("a moved rule whose text changed", () => {
  it("points at its backed-up file and the text restore", () => {
    const text = formatKnowledgeStoreBackupCheck({
      planId: "kmp_x",
      directory: "/d",
      manifestPresent: true,
      files: [],
      rules: [rule("rule_d", "changed", "active")],
    });
    expect(text).toContain(
      "backed up at files/docs/instructions/generated/rule_d.md; lervo knowledge rules restore rule_d --text-from-backup kmp_x",
    );
  });
});
