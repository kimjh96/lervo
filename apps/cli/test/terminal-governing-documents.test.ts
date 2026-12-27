import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { expect, it } from "vitest";

import { governingDocumentsNotice } from "../src/terminal-governing-documents.js";
import {
  emptiedKnowledgeSession,
  EMPTY_TERMINAL_KNOWLEDGE_SESSION,
  MAXIMUM_GOVERNING_TOLD_PATHS,
} from "../src/terminal-knowledge-session.js";
import { writeGoverningIndex } from "../src/turn-governance.js";
import { repository, sessionStart, tool } from "./knowledge-delivery-fixture.js";

const NOTICE =
  "Canonical documents that name a file this call reads or writes. Before you edit the file, read them; only their paths are given here:";

/** The fixture with an index in which one document names `apps/a.ts` and one only its directory. */
async function governed() {
  const root = await repository();
  await writeFile(resolve(root, "apps/b.ts"), "export {};\n");
  await writeGoverningIndex(root, {
    documents: ["docs/a.md", "docs/apps.md"],
    entries: { "apps/a.ts": [0], "apps/": [1], "docs/a.md": [1] },
    truncated: [],
  });
  await sessionStart(root, "startup");
  return root;
}
const context = (answer: Awaited<ReturnType<typeof tool>>) =>
  answer.hookSpecificOutput?.additionalContext ?? "";
const read = (root: string, path: string, extra = {}) =>
  tool(root, "Read", { file_path: resolve(root, path) }, extra);
const notice = (path: string) => `${NOTICE}\n- ${path}: docs/a.md`;

it("names a file's documents at its first read, once per context, a subagent's its own", async () => {
  const root = await governed();
  const first = context(await read(root, "apps/a.ts"));
  // The rules of the call come first.
  expect(first.indexOf("Split CLI modules")).toBeGreaterThanOrEqual(0);
  expect(first.endsWith(notice("apps/a.ts"))).toBe(true);
  expect(await read(root, "apps/a.ts")).toEqual({});
  const subagent = { agent_id: "sub-1", agent_type: "general-purpose" };
  expect(context(await read(root, "apps/a.ts", subagent))).toContain(notice("apps/a.ts"));
  expect(context(await read(root, "apps/a.ts", subagent))).not.toContain(NOTICE);
  await sessionStart(root, "compact");
  expect(context(await read(root, "apps/a.ts"))).toContain(notice("apps/a.ts"));
});

it("names them at a shell read, and not for a directory, a document, or a file only a directory covers", async () => {
  const root = await governed();
  expect(context(await tool(root, "Bash", { command: "ls apps/ && cat docs/a.md" }))).not.toContain(
    NOTICE,
  );
  expect(context(await read(root, "apps/b.ts"))).not.toContain(NOTICE);
  expect(context(await tool(root, "Bash", { command: "sed -n 1,5p apps/a.ts" }))).toContain(
    notice("apps/a.ts"),
  );
});

it("leaves a held write to its repeat, which carries the documents", async () => {
  const root = await governed();
  const edit = () =>
    tool(root, "Edit", {
      file_path: resolve(root, "apps/a.ts"),
      old_string: "export {};",
      new_string: "export const a = 1;",
    });
  const held = (await edit()).hookSpecificOutput;
  expect(held?.permissionDecision).toBe("deny");
  expect(held?.permissionDecisionReason).not.toContain(NOTICE);
  const repeated = await edit();
  expect(repeated.hookSpecificOutput?.permissionDecision).toBeUndefined();
  expect(context(repeated)).toContain(notice("apps/a.ts"));
});

it("remembers only the files that fit, bounded, and says nothing without an index", async () => {
  const root = await repository();
  const triggers = [{ kind: "read" as const, paths: ["apps/a.ts", "apps/b.ts"] }];
  const input = {
    evidenceRoot: root,
    triggers,
    session: EMPTY_TERMINAL_KNOWLEDGE_SESSION,
    characterLimit: 9_000,
  };
  expect(await governingDocumentsNotice(input)).toBeNull();
  await writeGoverningIndex(root, {
    documents: ["docs/a.md"],
    entries: { "apps/a.ts": [0], "apps/b.ts": [0] },
    truncated: [],
  });
  const oneLine = notice("apps/a.ts").length;
  expect(await governingDocumentsNotice({ ...input, characterLimit: oneLine + 1 })).toBeNull();
  const one = await governingDocumentsNotice({ ...input, characterLimit: oneLine + 2 });
  expect(one).toMatchObject({
    text: notice("apps/a.ts"),
    session: { governingToldPaths: ["apps/a.ts"] },
  });
  const next = await governingDocumentsNotice({ ...input, session: one!.session });
  expect(next?.text).toBe(notice("apps/b.ts"));

  const full = Array.from({ length: MAXIMUM_GOVERNING_TOLD_PATHS }, (_, index) => `${index}.ts`);
  const bounded = await governingDocumentsNotice({
    ...input,
    session: { ...input.session, governingToldPaths: full },
  });
  expect(bounded?.session.governingToldPaths).toEqual([...full.slice(2), "apps/a.ts", "apps/b.ts"]);
  expect(emptiedKnowledgeSession(bounded!.session, new Date(0)).governingToldPaths).toBeUndefined();
});
