// Plants each fault of a part, runs its test files, and writes what failed. Reads no record.
//   node run.mjs <root> <faults.json> <out dir> <part> <parts> [ids,comma]
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { resolve, relative } from "node:path";
import { tmpdir } from "node:os";
const [root, list, out, part, parts, only] = process.argv.slice(2);
const R = resolve(root);
mkdirSync(out, { recursive: true });
const { faults } = JSON.parse(readFileSync(list));
const until = Date.now() + Number(process.env.MINUTES ?? 100) * 60_000;
const mine = faults.filter((f, i) =>
  only ? only.split(",").includes(f.id) : i % Number(parts) === Number(part),
);
const LIMIT = Number(process.env.LIMIT ?? 420) * 1000;
function vitest(files, limit = LIMIT) {
  const json = resolve(tmpdir(), `pf-${process.pid}.json`);
  rmSync(json, { force: true });
  return new Promise((done) => {
    const c = spawn(
      "pnpm",
      [
        "exec",
        "vitest",
        "run",
        `--maxWorkers=${process.env.WORKERS ?? 2}`,
        "--config=scripts/quality/ci-vitest.config.mjs",
        "--reporter=json",
        `--outputFile=${json}`,
        ...files,
      ],
      { cwd: R, detached: true, stdio: ["ignore", "ignore", "pipe"] },
    );
    let err = "";
    c.stderr.on("data", (d) => {
      err = (err + d).slice(-1500);
    });
    let cut = false;
    const t = setTimeout(() => {
      cut = true;
      try {
        process.kill(-c.pid, "SIGKILL");
      } catch {}
    }, limit);
    c.on("close", () => {
      clearTimeout(t);
      const got = new Map();
      if (existsSync(json))
        for (const r of JSON.parse(readFileSync(json)).testResults) {
          const bad = r.assertionResults.filter((a) => a.status === "failed");
          got.set(relative(R, r.name), {
            ok: r.status === "passed" && !bad.length,
            ran: r.assertionResults.filter((a) => a.status === "passed" || a.status === "failed")
              .length,
            why: (bad[0]
              ? `${bad[0].fullName}: ${bad[0].failureMessages?.[0] ?? ""}`
              : (r.message ?? "")
            ).slice(0, 240),
          });
        }
      done({ cut, got, err });
    });
  });
}
async function run(files) {
  // file -> "pass" | "fail" | "hang" | "none"
  const res = new Map();
  const r = await vitest(files);
  if (!r.cut && r.got.size)
    for (const f of files) {
      const g = r.got.get(f);
      res.set(
        f,
        !g ? ["none", r.err.slice(-300)] : g.ok ? [g.ran ? "pass" : "none", ""] : ["fail", g.why],
      );
    }
  else if (files.length > 1)
    for (const f of files) for (const [k, v] of await run([f])) res.set(k, v);
  else res.set(files[0], [r.cut ? "hang" : "fail", r.err.slice(-300)]);
  return res;
}
const base = new Map();
const log = [];
const save = () => writeFileSync(resolve(out, `part-${part}.json`), JSON.stringify(log));
for (const f of mine) {
  if (Date.now() > until) {
    log.push({ id: f.id, skipped: "time" });
    continue;
  }
  const t0 = Date.now();
  const path = resolve(R, f.file);
  const s = readFileSync(path, "utf8");
  if (s.slice(f.start, f.end) !== f.from) throw new Error(`differs ${f.id}`);
  const runs = Object.fromEntries(f.tests.map((t) => [t, []]));
  const why = {};
  try {
    writeFileSync(path, s.slice(0, f.start) + f.to + s.slice(f.end));
    let files = f.tests;
    for (let i = 0; i < 3 && files.length; i++) {
      const r = await run(files);
      for (const [t, [x, w]] of r) {
        runs[t].push(x);
        if (w) why[t] ??= w;
      }
      files = files.filter((t) => ["fail", "hang"].includes(runs[t].at(-1)));
    }
  } finally {
    writeFileSync(path, s);
  }
  const failing = f.tests.filter(
    (t) => runs[t].length === 3 && runs[t].every((x) => x === "fail" || x === "hang"),
  );
  const unknown = failing.filter((t) => !base.has(t));
  for (let i = 0; i < 3 && unknown.length; i++)
    for (const [t, [x]] of await run(unknown)) (base.get(t) ?? base.set(t, []).get(t)).push(x);
  const caught = failing.filter((t) => base.get(t).every((x) => x === "pass"));
  log.push({
    id: f.id,
    runs,
    why,
    caught,
    base: Object.fromEntries(failing.map((t) => [t, base.get(t)])),
    s: Math.round((Date.now() - t0) / 1000),
  });
  save();
  console.log(f.id, f.file, `caught by ${caught.length} of ${f.tests.length}`, log.at(-1).s + "s");
}
save();
