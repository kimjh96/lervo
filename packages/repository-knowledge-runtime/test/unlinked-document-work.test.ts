import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { FileSystemCas } from "@lervo/cas";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import {
  applyInitPlan,
  createInitPlan,
  loadProjectManifest,
  resolveProjectPaths,
} from "@lervo/project";
import type { ProjectStorage } from "@lervo/project-storage";
import {
  finishWork,
  keepDocumentAlone,
  LERVO,
  readUnlinkedBacklog,
  refreshRepositoryLinkWeb,
  RELATION_WEB_STATE_PATH,
  retireParty,
  UNLINKED_ASK_INTERVAL_MILLISECONDS,
  UNLINKED_BACKLOG_PATH,
  UNLINKED_RECORD_BATCH,
  updateUnlinkedBacklog,
  type WorkAgent,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import { moveUnlinkedDocumentWork, UNLINKED_WORK_TITLE } from "../src/unlinked-document-work.js";
import { moveWork, readWorkLedger } from "../src/work-record-store.js";

const roots: string[] = [];
const opened: { close(): unknown }[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const agent = (letter: string): WorkAgent => ({
  kind: "agent",
  agentId: `agt_${letter.repeat(24)}`,
  workspaceId: `wsp_${letter.repeat(24)}`,
});
const delegate = agent("a");
const heir = agent("b");
const DAY = UNLINKED_ASK_INTERVAL_MILLISECONDS;

function run(root: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}

async function project(writableEventSchemaVersion: 22 | 23 | 24 = 24): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-unlinked-work-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_unlinked_work" }));
  const paths = resolveProjectPaths(root);
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: (await loadProjectManifest(root)).projectId,
    writableEventSchemaVersion,
  });
  opened.push(events);
  run(root, "init", "--quiet", "--initial-branch=main");
  run(root, "config", "user.email", "test@example.invalid");
  run(root, "config", "user.name", "Test");
  run(root, "commit", "--quiet", "--allow-empty", "--message", "start");
  return {
    manifest: await loadProjectManifest(root),
    paths,
    events,
    artifacts: await FileSystemCas.open(paths.cas),
    writableEventSchemaVersion,
    close: async () => {},
  };
}

const old = (count: number) =>
  Array.from({ length: count }, (_, index) => `docs/specifications/old-${index}.md`);

/** A project with `count` documents nothing links, and the resident's look at a time from the first. */
async function backlog(count: number, version: 23 | 24 = 24) {
  const storage = await project(version);
  const root = storage.paths.repositoryRoot;
  const write = async (path: string, content: string) => {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), content);
  };
  for (const path of old(count)) await write(path, "# Old\n");
  // The web's own clock is the real one, so the looks follow it.
  const start = Date.now();
  const at = (later: number) => new Date(start + later);
  const link = (paths: readonly string[]) =>
    write(
      "docs/specifications/README.md",
      `# Docs\n\n${paths.map((path) => `[Old](${path.split("/").at(-1)})`).join(" ")}\n`,
    );
  const look = async (later: number, handler: WorkAgent | null = delegate) => {
    const web = await refreshRepositoryLinkWeb(root, new Date());
    if ("failure" in web) throw new Error(web.failure);
    await moveUnlinkedDocumentWork({
      storage,
      root,
      handler: () => Promise.resolve(handler),
      now: at(later),
    });
  };
  const records = () =>
    [...readWorkLedger(storage).records.values()].filter(
      ({ requester, title }) => requester.kind === "lervo" && title === UNLINKED_WORK_TITLE,
    );
  const state = async () => (await readUnlinkedBacklog(root)).backlog;
  const finish = (itemId: string, later: number) =>
    moveWork(
      storage,
      (ledger) =>
        finishWork(ledger, {
          itemId,
          by: delegate,
          turnItemId: itemId,
          result: { commit: null, branch: null, verdict: null, messageDigest: null },
          now: at(later).toISOString(),
        }),
      { now: at(later).toISOString() },
    );
  return { storage, root, at, write, link, look, records, state, finish };
}

describe("ADR-1108 a record for the documents nothing links", () => {
  it("asks the delegate about one batch, closes it once settled, and asks about the next a day later", async () => {
    const paths = old(UNLINKED_RECORD_BATCH + 2);
    const { root, at, link, look, records, state } = await backlog(paths.length);
    await look(0);
    const [first] = records();
    expect(first).toMatchObject({
      state: "open",
      requester: LERVO,
      worker: delegate,
      with: delegate,
    });
    const asked = [...paths].sort().slice(0, UNLINKED_RECORD_BATCH);
    expect(await state()).toMatchObject({
      route: "record",
      batch: { itemId: first!.itemId, paths: asked },
    });
    // One is left, so the record stays, with no second one beside it.
    await link(asked.slice(1));
    await look(2 * DAY);
    expect(records()).toHaveLength(1);
    expect(records()[0]).toMatchObject({ state: "open", revision: first!.revision });
    // A reason settles it as a link does.
    await keepDocumentAlone(root, asked[0]!, "Opened by its address", at(0));
    await look(2 * DAY + 1);
    expect(records()[0]).toMatchObject({ state: "done" });
    expect((await state()).batch).toBeNull();
    await look(2 * DAY + 2);
    expect(records()).toHaveLength(2);
    expect((await state()).batch?.paths).toEqual(paths.filter((path) => !asked.includes(path)));
  });

  it("opens no second record within a day of the first", async () => {
    const { link, look, records } = await backlog(UNLINKED_RECORD_BATCH + 1);
    await look(0);
    await link(old(UNLINKED_RECORD_BATCH));
    await look(1);
    expect(records().map(({ state }) => state)).toEqual(["done"]);
    await look(DAY - 1);
    expect(records()).toHaveLength(1);
    await look(DAY);
    expect(records()).toHaveLength(2);
  });

  it("opens no record when every document is linked, and looks for nobody while none is due", async () => {
    const { storage, root, at, link, look, records, state } = await backlog(1);
    await link(old(1));
    await look(0);
    expect(records()).toEqual([]);
    expect(await state()).toMatchObject({ route: "record", askedAt: null });
    let asked = 0;
    const handler = () => {
      asked += 1;
      return Promise.resolve(delegate);
    };
    await moveUnlinkedDocumentWork({ storage, root, handler, now: at(1) });
    expect(asked).toBe(0);
  });

  it("gives a result a day to land, then sends it back", async () => {
    const { finish, look, records } = await backlog(1);
    await look(0);
    const { itemId } = records()[0]!;
    expect(finish(itemId, 1).ok).toBe(true);
    await look(DAY);
    expect(records()[0]).toMatchObject({ state: "open", with: LERVO });
    await look(DAY + 2);
    expect(records()[0]).toMatchObject({ state: "open", with: delegate, result: null });
  });

  it("asks at turn ends when nobody acts for the owner, and gives a record once somebody does", async () => {
    const { look, records, state } = await backlog(1);
    await look(0, null);
    expect(records()).toEqual([]);
    expect(await state()).toMatchObject({ route: "turn_end", askedAt: null });
    await look(1);
    expect(records()).toHaveLength(1);
    expect((await state()).route).toBe("record");
  });

  it("asks at turn ends while readers may not know Lervo as a requester", async () => {
    const { look, records, state } = await backlog(1, 23);
    await look(0);
    expect(records()).toEqual([]);
    expect((await state()).route).toBe("turn_end");
  });

  it.each([
    ["hands the record to the delegate named now", heir, "open", "record"],
    ["closes it and asks at turn ends when there is none", null, "done", "turn_end"],
  ] as const)("when its worker is gone, %s", async (_, next, recordState, route) => {
    const { storage, at, look, records, state } = await backlog(1);
    await look(0);
    const now = at(1).toISOString();
    moveWork(storage, (ledger) => retireParty(ledger, { party: delegate, lead: agent("c") }), {
      now,
    });
    await look(2, next);
    expect(records()[0]).toMatchObject({ state: recordState, ...(next && { with: next }) });
    expect((await state()).route).toBe(route);
  });

  it("asks about documents again when the state was lost under an open record", async () => {
    const { root, look, records, state } = await backlog(1);
    await look(0);
    await rm(resolve(root, UNLINKED_BACKLOG_PATH));
    await look(1);
    expect(records()).toHaveLength(1);
    expect((await state()).batch).toEqual({ itemId: records()[0]!.itemId, paths: old(1) });
  });

  it("takes no batch of another record for the open one's", async () => {
    const { root, look, records, state } = await backlog(1);
    await look(0);
    const batch = { itemId: `pli_${"f".repeat(24)}`, paths: ["docs/gone.md"] };
    await updateUnlinkedBacklog(root, (current) => ({ ...current, batch }));
    await look(1);
    expect(records()[0]).toMatchObject({ state: "open" });
    expect((await state()).batch).toEqual({ itemId: records()[0]!.itemId, paths: old(1) });
  });

  it("changes no record while the state cannot be read, and goes on where it was", async () => {
    const paths = old(UNLINKED_RECORD_BATCH + 2);
    const { root, at, look, records, state } = await backlog(paths.length);
    await look(0);
    for (const path of (await state()).batch!.paths)
      await keepDocumentAlone(root, path, "Why", at(1));
    await look(2);
    const before = await state();
    const file = resolve(root, UNLINKED_BACKLOG_PATH);
    await chmod(file, 0o000);
    await expect(look(3)).rejects.toMatchObject({ code: "unlinked_backlog_unreadable" });
    await chmod(file, 0o600);
    expect(records().map(({ state: recordState }) => recordState)).toEqual(["done"]);
    expect(await state()).toEqual(before);
    await look(DAY);
    expect((await state()).batch?.itemId).toBe(
      records().find(({ state: recordState }) => recordState === "open")!.itemId,
    );
  });

  it("keeps why a look failed until one finishes, and reports it", async () => {
    const { storage, root, at, look, state } = await backlog(1);
    const failing = moveUnlinkedDocumentWork({
      storage,
      root,
      handler: () =>
        Promise.reject(
          Object.assign(new Error("no agents"), { code: "agent_registry_unreadable" }),
        ),
      now: at(0),
    });
    await expect(failing).rejects.toThrow();
    await look(1);
    expect((await state()).failure).toBeNull();
    await rm(resolve(root, RELATION_WEB_STATE_PATH));
    await expect(
      moveUnlinkedDocumentWork({
        storage,
        root,
        handler: () => Promise.resolve(delegate),
        now: at(2),
      }),
    ).rejects.toThrow("relation web");
    expect((await state()).failure).toEqual({
      code: "unlinked_look_failed",
      at: at(2).toISOString(),
    });
  });
});
