import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import type { KnowledgeDeliveryReading, KnowledgeWrittenFile } from "@lervo/adapter-contract";
import { describe, expect, it } from "vitest";

import { addWrittenFiles } from "../src/denial-call-reading.js";

const write = (file_path: string, content: string) => ({ file_path, content });

describe("the files a turn's earlier calls wrote (ADR-0761)", () => {
  it("keeps a file written again once, and one past the text bound without its text", () => {
    const written: KnowledgeWrittenFile[] = [];
    addWrittenFiles(claudeKnowledge, "Write", write("/r/a.sh", "x"), written);
    addWrittenFiles(claudeKnowledge, "Write", write("/r/a.sh", "x"), written);
    addWrittenFiles(claudeKnowledge, "Write", write("/r/a.sh", "y"), written);
    expect(written).toEqual([
      { name: "a.sh", path: true, content: "x" },
      { name: "a.sh", path: true, content: "y" },
    ]);
    addWrittenFiles(claudeKnowledge, "Write", write("/r/big.sh", "z".repeat(256 * 1024)), written);
    addWrittenFiles(
      claudeKnowledge,
      "Write",
      write("/r/fits.sh", "z".repeat(256 * 1024 - 2)),
      written,
    );
    expect(written.slice(2)).toEqual([
      { name: "big.sh", path: true, content: null },
      { name: "fits.sh", path: true, content: "z".repeat(256 * 1024 - 2) },
    ]);
  });

  it("adds nothing for a reading that throws", () => {
    const throwing = {
      ...claudeKnowledge,
      writtenFiles: () => {
        throw new Error("unreadable");
      },
    } satisfies KnowledgeDeliveryReading;
    const written: KnowledgeWrittenFile[] = [];
    addWrittenFiles(throwing, "Write", write("/r/a.sh", "x"), written);
    expect(written).toEqual([]);
  });
});
