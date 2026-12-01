import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { FileSystemCas } from "@lervo/cas";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import { sha256, type KnowledgeItemKind } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import { exportKnowledgeStore, importKnowledgeStore } from "../src/knowledge-store-exchange.js";
import { readKnowledgeStore, writeKnowledge } from "../src/knowledge-store.js";

const roots: string[] = [];
const closers: (() => Promise<void>)[] = [];
const previousHome = process.env.LERVO_USER_STATE_DIRECTORY;
afterEach(async () => {
  process.env.LERVO_USER_STATE_DIRECTORY = previousHome;
  await Promise.all(closers.splice(0).map((close) => close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const projectId = "prj_store_exchange";
const ruleId = `rule_${"a".repeat(24)}`;
const catalogId = `catalog_${"c".repeat(24)}`;

/** One host: its own user state directory (identity key) and its own store. */
async function host(): Promise<{ storage: KnowledgeStoreStorage; home: string }> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-store-exchange-"));
  roots.push(root);
  const events = await SQLiteEventStore.open({
    path: join(root, "events.sqlite"),
    projectId,
    writableEventSchemaVersion: 20,
  });
  const artifacts = await FileSystemCas.open(join(root, "cas"));
  const storage = {
    manifest: { projectId } as KnowledgeStoreStorage["manifest"],
    events,
    artifacts,
    writableEventSchemaVersion: 20,
    close: async () => events.close(),
  } satisfies KnowledgeStoreStorage;
  closers.push(storage.close);
  return { storage, home: join(root, "home") };
}

let requests = 0;
async function write(
  storage: KnowledgeStoreStorage,
  itemId: string,
  kind: KnowledgeItemKind,
  text: string,
  origin: "owner" | "lervo" = "owner",
): Promise<void> {
  const bytes = new TextEncoder().encode(text);
  requests += 1;
  await writeKnowledge(storage, {
    request: {
      requestId: `kwr_${sha256(`exchange-${requests}`).slice(7, 31)}`,
      origin,
      baseVersion: readKnowledgeStore(storage).version,
      afterRequestIds: [],
      changes: [{ itemId, kind, contentHash: sha256(bytes) }],
    },
    contents: new Map([[sha256(bytes), bytes]]),
    writer: "local",
  });
}

describe("knowledge store export and import", () => {
  it("moves a whole store to an empty host and imports the same bundle once", async () => {
    const mac = await host();
    process.env.LERVO_USER_STATE_DIRECTORY = mac.home;
    await write(mac.storage, ruleId, "owner_rule", "# Rule\n\nOne.\n");
    await write(mac.storage, catalogId, "catalog_entry", "catalog\n", "lervo");
    const exported = await exportKnowledgeStore(mac.storage);
    expect(exported.versions).toBe(2);
    expect(exported.digest).toBe(sha256(exported.bytes));

    const fresh = await host();
    process.env.LERVO_USER_STATE_DIRECTORY = fresh.home;
    const result = await importKnowledgeStore(fresh.storage, exported.bytes);
    expect(result.resolvedItemIds.sort()).toEqual([catalogId, ruleId].sort());
    expect(result.conflictItemIds).toEqual([]);
    const ledger = readKnowledgeStore(fresh.storage);
    expect(ledger.items.get(ruleId)?.contentHash).toBe(sha256("# Rule\n\nOne.\n"));
    const merged = fresh.storage.events.list({ types: ["knowledge.store.merged"] });
    expect(merged).toHaveLength(2);
    // The same bundle again changes nothing.
    const again = await importKnowledgeStore(fresh.storage, exported.bytes);
    expect(again.resolvedItemIds).toEqual([]);
    expect(readKnowledgeStore(fresh.storage).version).toBe(ledger.version);
  });

  it("puts the imported owner text in effect on a both-sides change and records the conflict", async () => {
    const mac = await host();
    process.env.LERVO_USER_STATE_DIRECTORY = mac.home;
    await write(mac.storage, ruleId, "owner_rule", "# Rule\n\nMac.\n");
    const exported = await exportKnowledgeStore(mac.storage);

    const other = await host();
    process.env.LERVO_USER_STATE_DIRECTORY = other.home;
    await write(other.storage, ruleId, "owner_rule", "# Rule\n\nOther.\n");
    const result = await importKnowledgeStore(other.storage, exported.bytes);
    expect(result.conflictItemIds).toEqual([ruleId]);
    const ledger = readKnowledgeStore(other.storage);
    expect(ledger.items.get(ruleId)?.contentHash).toBe(sha256("# Rule\n\nMac.\n"));
    // The earlier text stays in history and the conflict is recorded and resolved.
    expect(ledger.history.get(ruleId)?.map((entry) => entry.contentHash)).toEqual([
      sha256("# Rule\n\nOther.\n"),
      sha256("# Rule\n\nMac.\n"),
    ]);
    const resolved = other.storage.events.list({ types: ["knowledge.store.conflict.resolved"] });
    expect(resolved.map((event) => event.payload)).toEqual([
      expect.objectContaining({
        itemId: ruleId,
        discardedContentHash: sha256("# Rule\n\nOther.\n"),
      }),
    ]);
  });

  it("refuses a bundle of another project or with content that does not match its hash", async () => {
    const mac = await host();
    process.env.LERVO_USER_STATE_DIRECTORY = mac.home;
    await write(mac.storage, ruleId, "owner_rule", "# Rule\n\nMac.\n");
    const exported = await exportKnowledgeStore(mac.storage);
    const bundle = JSON.parse(new TextDecoder().decode(exported.bytes));
    const other = await host();
    const foreign = new TextEncoder().encode(JSON.stringify({ ...bundle, projectId: "prj_other" }));
    await expect(importKnowledgeStore(other.storage, foreign)).rejects.toThrow("prj_other");
    const [hash] = Object.keys(bundle.contents);
    const tampered = new TextEncoder().encode(
      JSON.stringify({
        ...bundle,
        contents: { [hash!]: Buffer.from("tampered").toString("base64") },
      }),
    );
    await expect(importKnowledgeStore(other.storage, tampered)).rejects.toThrow(
      "does not match its bytes",
    );
  });

  it("refuses a bundle holding an item kind this writer cannot publish, before writing anything", async () => {
    const mac = await host();
    process.env.LERVO_USER_STATE_DIRECTORY = mac.home;
    await write(mac.storage, catalogId, "catalog_entry", "catalog\n", "lervo");
    const exported = await exportKnowledgeStore(mac.storage);
    // A newer Lervo's kind: readers accept it (schema 21), this writer does not.
    const newer = new TextDecoder()
      .decode(exported.bytes)
      .replaceAll('"catalog_entry"', '"team_playbook"');
    const other = await host();
    await expect(
      importKnowledgeStore(other.storage, new TextEncoder().encode(newer)),
    ).rejects.toThrow("of kind team_playbook, which this Lervo cannot write");
    expect(readKnowledgeStore(other.storage).version).toBe(0);
  });
});
