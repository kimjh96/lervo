import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import { describe, expect, it } from "vitest";

import { readKnowledgeContent } from "../src/knowledge-store.js";

const hash = `sha256:${"a".repeat(64)}`;

function storage(artifacts: {
  get: (uri: string) => Promise<Uint8Array>;
  has: (uri: string) => Promise<boolean>;
}): { storage: KnowledgeStoreStorage; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    storage: {
      artifacts: {
        get: async (uri: string) => {
          calls.push("get");
          return artifacts.get(uri);
        },
        has: async (uri: string) => {
          calls.push("has");
          return artifacts.has(uri);
        },
      },
    } as unknown as KnowledgeStoreStorage,
  };
}

describe("reading store content (knowledge delivery, the hook's read path)", () => {
  it("reads an object once, since a read already verifies it", async () => {
    const bytes = new TextEncoder().encode("rule");
    const read = storage({ get: async () => bytes, has: async () => true });
    expect(await readKnowledgeContent(read.storage, hash)).toBe(bytes);
    expect(read.calls).toEqual(["get"]);
  });

  it("tells a missing object apart from a damaged one", async () => {
    const missing = storage({
      get: async () => {
        throw new Error("not found");
      },
      has: async () => false,
    });
    await expect(readKnowledgeContent(missing.storage, hash)).rejects.toMatchObject({
      code: "knowledge_content_missing",
    });
    const damaged = new Error("integrity");
    const present = storage({
      get: async () => {
        throw damaged;
      },
      has: async () => true,
    });
    await expect(readKnowledgeContent(present.storage, hash)).rejects.toBe(damaged);
  });
});
