import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, expect, it, vi } from "vitest";

import { runKnowledgeQuery } from "../src/knowledge-query-command.js";
import {
  KNOWLEDGE_QUERY_STORE_BUSY,
  knowledgeQueryFailure,
} from "../src/knowledge-query-failure.js";
import { knowledgeUsage } from "../src/knowledge-usage.js";

// Evidence collection fails with whatever the test puts here, the way a store failure reaches it.
const failure = vi.hoisted(() => ({ error: undefined as unknown }));
vi.mock("@lervo/repository-context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lervo/repository-context")>()),
  collectInteractiveKnowledgeSources: () => Promise.reject(failure.error),
}));

const roots: string[] = [];
afterEach(async () => {
  failure.error = undefined;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function scratch(name: string): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), `lervo-query-failure-${name}-`));
  roots.push(root);
  return root;
}

/** SQLite's own error for a write lock another connection holds, with `extended` codes on. */
async function lockError(kind: "busy" | "snapshot"): Promise<Error & { errcode: number }> {
  const path = resolve(await scratch("sqlite"), "store.sqlite");
  const holder = new DatabaseSync(path);
  const waiter = new DatabaseSync(path);
  try {
    holder.exec("PRAGMA journal_mode = WAL; CREATE TABLE t (x); INSERT INTO t VALUES (1);");
    waiter.exec("PRAGMA busy_timeout = 0;");
    if (kind === "busy") {
      holder.exec("BEGIN IMMEDIATE;");
      waiter.exec("BEGIN IMMEDIATE;");
    } else {
      // A read transaction cannot become a write once another connection committed after it.
      waiter.exec("BEGIN;");
      waiter.prepare("SELECT count(*) FROM t").get();
      holder.exec("INSERT INTO t VALUES (2);");
      waiter.exec("INSERT INTO t VALUES (3);");
    }
  } catch (error) {
    return error as Error & { errcode: number };
  } finally {
    holder.close();
    waiter.close();
  }
  throw new Error(`SQLite raised no ${kind} error.`);
}

async function query(root: string, args: string[]) {
  let stdout = "";
  let stderr = "";
  const code = await runKnowledgeQuery(args, {
    cwd: root,
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
  });
  return { code, stdout, stderr };
}

async function project(): Promise<string> {
  const root = await scratch("project");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_queryfailure" }));
  return root;
}

it("names SQLite lock contention with a fixed code, SQLite's extended code, and the retry", async () => {
  const busy = await lockError("busy");
  const snapshot = await lockError("snapshot");
  expect([busy.errcode, snapshot.errcode]).toEqual([5, 517]);

  for (const error of [busy, snapshot]) {
    const named = knowledgeQueryFailure(error) as Error & {
      code: string;
      details: Record<string, unknown>;
    };
    expect(named.code).toBe(KNOWLEDGE_QUERY_STORE_BUSY);
    expect(named.message).toBe(
      `Lervo could not finish the query because another Lervo process held a lock on a store the query uses (SQLite result code ${error.errcode}). Run the same query again.`,
    );
    expect(named.details).toEqual({ sqliteCode: error.errcode });
    expect(named.cause).toBe(error);
  }

  // Any other failure, a SQLite one included, stays itself.
  const other = Object.assign(new Error("database disk image is malformed"), { errcode: 11 });
  expect(knowledgeQueryFailure(other)).toBe(other);
  const coded = Object.assign(new Error("Layout invalid."), { code: "storage_layout_invalid" });
  expect(knowledgeQueryFailure(coded)).toBe(coded);
});

it("prints a busy store's code and next step instead of the command usage", async () => {
  const root = await project();
  failure.error = await lockError("busy");

  const text = await query(root, ["CI"]);
  expect(text.code).toBe(1);
  expect(text.stdout).toBe("");
  expect(text.stderr).toBe(
    `${KNOWLEDGE_QUERY_STORE_BUSY}: Lervo could not finish the query because another Lervo process held a lock on a store the query uses (SQLite result code 5). Run the same query again.\n`,
  );

  const json = await query(root, ["--json", "CI"]);
  expect(json.code).toBe(1);
  expect(json.stderr).toBe("");
  expect(JSON.parse(json.stdout)).toMatchObject({
    status: "failed",
    error: { code: KNOWLEDGE_QUERY_STORE_BUSY, sqliteCode: 5 },
  });
});

it("reports any other failure after accepted arguments as itself, without the usage", async () => {
  const root = await project();
  failure.error = Object.assign(new Error("The project storage layout is invalid."), {
    code: "storage_layout_invalid",
  });

  const text = await query(root, ["CI"]);
  expect(text.code).toBe(1);
  expect(text.stderr).toBe("storage_layout_invalid: The project storage layout is invalid.\n");
});

it("answers a refused argument with the command usage", async () => {
  const root = await project();
  for (const args of [[], ["--unknown", "CI"]]) {
    const text = await query(root, args);
    expect(text.code).toBe(1);
    expect(text.stderr.endsWith(`\n${knowledgeUsage}\n`)).toBe(true);
  }
  expect((await query(root, [])).stderr).toBe(
    `command_arguments_invalid: A query sentence is required.\n${knowledgeUsage}\n`,
  );
});
