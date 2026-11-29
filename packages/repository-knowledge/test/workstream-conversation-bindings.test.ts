import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  conversationWorkstream,
  readWorkstreamBranchBindings,
  readWorkstreamConversationBindings,
  WORKSTREAM_BRANCH_BINDINGS_PATH,
  WORKSTREAM_CONVERSATION_BINDINGS_PATH,
  withConversationBinding,
  withConversationSelected,
  withoutConversationBindings,
  writeWorkstreamConversationBindings,
} from "../src/index.js";

const roots: string[] = [];
/** The contract's bound on conversation bindings. */
const MAXIMUM_CONVERSATION_BINDINGS = 256;

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-conversation-bindings-"));
  roots.push(root);
  return root;
}

const conversation = (index: number) => `wsp_${index.toString(16).padStart(24, "0")}`;
const workstream = (index: number) => `wks_${index.toString(16).padStart(24, "0")}`;

describe("workstream conversation bindings", () => {
  it("round-trips through an owner-only file and reads as absent before the first write", async () => {
    const root = await repository();
    expect(await readWorkstreamConversationBindings(root)).toBeNull();

    const bindings = withConversationBinding(null, {
      conversationId: conversation(1),
      workstreamId: workstream(1),
    });
    await writeWorkstreamConversationBindings(root, bindings);

    const read = await readWorkstreamConversationBindings(root);
    expect(read).toEqual({
      schemaVersion: 1,
      bindings: [{ conversationId: conversation(1), workstreamId: workstream(1) }],
    });
    expect(conversationWorkstream(read, conversation(1))).toBe(workstream(1));
    expect(conversationWorkstream(read, conversation(2))).toBeUndefined();
    const mode = (await stat(resolve(root, WORKSTREAM_CONVERSATION_BINDINGS_PATH))).mode & 0o777;
    expect(mode).toBe(0o600);
  });

  it("moves a re-bound conversation to the newest place and drops the oldest past the bound", () => {
    let bindings = null;
    for (let index = 0; index < MAXIMUM_CONVERSATION_BINDINGS; index += 1)
      bindings = withConversationBinding(bindings, {
        conversationId: conversation(index),
        workstreamId: workstream(index),
      });
    // Re-binding the oldest makes the second-oldest the next to go.
    bindings = withConversationBinding(bindings, {
      conversationId: conversation(0),
      workstreamId: workstream(999),
    });
    expect(bindings!.bindings).toHaveLength(MAXIMUM_CONVERSATION_BINDINGS);
    bindings = withConversationBinding(bindings, {
      conversationId: conversation(MAXIMUM_CONVERSATION_BINDINGS),
      workstreamId: workstream(MAXIMUM_CONVERSATION_BINDINGS),
    });

    expect(bindings.bindings).toHaveLength(MAXIMUM_CONVERSATION_BINDINGS);
    expect(conversationWorkstream(bindings, conversation(1))).toBeUndefined();
    expect(conversationWorkstream(bindings, conversation(0))).toBe(workstream(999));
    expect(conversationWorkstream(bindings, conversation(2))).toBe(workstream(2));
    expect(bindings.bindings.at(-1)).toEqual({
      conversationId: conversation(MAXIMUM_CONVERSATION_BINDINGS),
      workstreamId: workstream(MAXIMUM_CONVERSATION_BINDINGS),
    });
  });

  it("evicts the least recently used conversation, refreshing a selected one from the older half", () => {
    let bindings = null;
    for (let index = 0; index < MAXIMUM_CONVERSATION_BINDINGS; index += 1)
      bindings = withConversationBinding(bindings, {
        conversationId: conversation(index),
        workstreamId: workstream(index),
      });
    // A selection in the newest half writes nothing; one in the older half moves to the end.
    expect(
      withConversationSelected(bindings, conversation(MAXIMUM_CONVERSATION_BINDINGS / 2)),
    ).toBeNull();
    expect(withConversationSelected(bindings, conversation(999))).toBeNull();
    bindings = withConversationSelected(bindings, conversation(0))!;
    expect(bindings.bindings.at(-1)).toEqual({
      conversationId: conversation(0),
      workstreamId: workstream(0),
    });

    // Conversation 0 was first recorded but most recently used, so conversation 1 goes.
    bindings = withConversationBinding(bindings, {
      conversationId: conversation(MAXIMUM_CONVERSATION_BINDINGS),
      workstreamId: workstream(MAXIMUM_CONVERSATION_BINDINGS),
    });
    expect(bindings.bindings).toHaveLength(MAXIMUM_CONVERSATION_BINDINGS);
    expect(conversationWorkstream(bindings, conversation(1))).toBeUndefined();
    expect(conversationWorkstream(bindings, conversation(0))).toBe(workstream(0));
  });

  it("removes retired conversations and reports when none was bound", () => {
    const bindings = withConversationBinding(
      withConversationBinding(null, {
        conversationId: conversation(1),
        workstreamId: workstream(1),
      }),
      { conversationId: conversation(2), workstreamId: workstream(2) },
    );
    expect(withoutConversationBindings(bindings, [conversation(3)])).toBeNull();
    expect(withoutConversationBindings(null, [conversation(1)])).toBeNull();
    expect(withoutConversationBindings(bindings, [conversation(1), conversation(3)])).toEqual({
      schemaVersion: 1,
      bindings: [{ conversationId: conversation(2), workstreamId: workstream(2) }],
    });
  });

  it("fails closed on an invalid, duplicated, or linked file", async () => {
    const root = await repository();
    const path = resolve(root, WORKSTREAM_CONVERSATION_BINDINGS_PATH);
    await mkdir(resolve(path, ".."), { recursive: true });
    const entry = { conversationId: conversation(1), workstreamId: workstream(1) };
    for (const content of [
      "not json",
      JSON.stringify({ schemaVersion: 2, bindings: [] }),
      JSON.stringify({ schemaVersion: 1, bindings: [entry, entry] }),
      JSON.stringify({ schemaVersion: 1, bindings: [{ ...entry, path: "/tmp" }] }),
      JSON.stringify({ schemaVersion: 1, bindings: [{ ...entry, conversationId: "main" }] }),
    ]) {
      await writeFile(path, content);
      await expect(readWorkstreamConversationBindings(root)).rejects.toMatchObject({
        code: "knowledge_reconciliation_conflict",
      });
    }
    await rm(path);
    await writeFile(resolve(root, "elsewhere.json"), JSON.stringify({ schemaVersion: 1 }));
    await symlink(resolve(root, "elsewhere.json"), path);
    await expect(readWorkstreamConversationBindings(root)).rejects.toMatchObject({
      code: "knowledge_source_unsafe",
    });
    await expect(
      writeWorkstreamConversationBindings(root, { schemaVersion: 1, bindings: [entry, entry] }),
    ).rejects.toMatchObject({ code: "knowledge_reconciliation_conflict" });
  });

  it("leaves the branch bindings file to its own format", async () => {
    const root = await repository();
    const legacy = { schemaVersion: 1, defaultBranch: "main", bindings: { main: workstream(1) } };
    await mkdir(resolve(root, ".lervo/state/workstreams"), { recursive: true });
    await writeFile(resolve(root, WORKSTREAM_BRANCH_BINDINGS_PATH), JSON.stringify(legacy));
    await writeWorkstreamConversationBindings(
      root,
      withConversationBinding(null, {
        conversationId: conversation(1),
        workstreamId: workstream(1),
      }),
    );

    expect(await readWorkstreamBranchBindings(root)).toEqual(legacy);
    expect(
      JSON.parse(await readFile(resolve(root, WORKSTREAM_BRANCH_BINDINGS_PATH), "utf8")),
    ).toEqual(legacy);
  });
});
