import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

import { ModuleKind, ScriptTarget, transpileModule } from "typescript";
import { describe, expect, it } from "vitest";

import { iterateStatement } from "../src/index.js";

describe("statement rows", () => {
  it("returns every row with its parameters and closes the cursor when the reader stops", () => {
    const database = new DatabaseSync(":memory:");
    try {
      database.exec("CREATE TABLE items (value INTEGER); INSERT INTO items VALUES (1), (2), (3);");
      const statement = database.prepare("SELECT value FROM items WHERE value >= ? ORDER BY value");
      expect([...iterateStatement(statement, 2)].map((row) => ({ ...(row as object) }))).toEqual([
        { value: 2 },
        { value: 3 },
      ]);
      for (const row of iterateStatement(database.prepare("SELECT value FROM items"))) {
        expect(row).toBeDefined();
        break;
      }
      // A cursor left open would make the table busy.
      database.exec("DROP TABLE items");
    } finally {
      database.close();
    }
  });

  // Node 22.13, which CI runs, finalizes an unreferenced statement mid-iteration; later Node
  // versions keep it, so there this test passes either way.
  it("holds the statement across garbage collections while its rows are read", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-statement-rows-"));
    try {
      const source = await readFile(new URL("../src/statement-rows.ts", import.meta.url), "utf8");
      const compiled = transpileModule(source, {
        compilerOptions: { target: ScriptTarget.ES2022, module: ModuleKind.ESNext },
      });
      await writeFile(resolve(root, "statement-rows.js"), compiled.outputText);
      await writeFile(resolve(root, "package.json"), JSON.stringify({ type: "module" }));
      const module = JSON.stringify(pathToFileURL(resolve(root, "statement-rows.js")).href);
      const result = spawnSync(process.execPath, ["--expose-gc", "--input-type=module", "-"], {
        encoding: "utf8",
        timeout: 15_000,
        input: `
          import assert from 'node:assert/strict';
          import { DatabaseSync } from 'node:sqlite';
          import { setImmediate } from 'node:timers/promises';
          import { iterateStatement } from ${module};
          const database = new DatabaseSync(':memory:');
          database.exec('CREATE TABLE items(value); INSERT INTO items VALUES (1), (2), (3)');
          const collect = async () => { await setImmediate(); gc(); await setImmediate(); gc(); };
          try {
            const rows = iterateStatement(database.prepare('SELECT value FROM items ORDER BY value DESC'));
            await collect();
            assert.equal(rows.next().value.value, 3);
            await collect();
            assert.equal(rows.next().value.value, 2);
            await collect();
            assert.equal(rows.next().value.value, 1);
            assert.equal(rows.next().done, true);
            const stopped = iterateStatement(database.prepare('SELECT value FROM items'));
            assert.equal(stopped.next().done, false);
            await collect();
            stopped.return();
            database.exec('DROP TABLE items');
            console.log('statement-rows-held');
          } finally { database.close(); }
        `,
      });
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout.trim()).toBe("statement-rows-held");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
