// Looks for misses beyond the tests each fault ran: every test file runs once with all caught faults
// planted together whose proof holds for it. It must pass; a failure is cut down to one fault.
//   node sweep.mjs <root,root…> <faults.json> <out.json> <part> <parts> <marks.json…>
// CONTROL=<count>: only that many caught pairs, whose mark is taken away first; each must be found.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { hash } from "./order.mjs";
import { KNOWN_MISS_FILES, ROUNDS, SWEEP_LIMIT_S, SWEEP_WORKERS } from "./settings.mjs";
import { failingThrice, passingThrice, runTests } from "./test-runs.mjs";

const [roots, list, out, part, parts, ...sources] = process.argv.slice(2);
const until = Date.now() + Number(process.env.MINUTES) * 60_000;
const faults = new Map(
  JSON.parse(readFileSync(list, "utf8")).faults.map((each) => [each.id, each]),
);
const marks = {};
for (const path of sources) {
  const bytes = readFileSync(path);
  Object.assign(marks, JSON.parse(path.endsWith(".gz") ? gunzipSync(bytes) : bytes));
}
const caught = JSON.parse(readFileSync(process.env.CAUGHT, "utf8"));
const files = JSON.parse(readFileSync(process.env.TEST_FILES, "utf8"));
const ids = Object.keys(marks);
/** Known misses, by their records: the sweep looks for others. */
const known = JSON.parse(readFileSync(process.env.KNOWN_MISSES, "utf8"));
const spoiled = new Set(Object.keys(known));
const log = [];
const notes = [];
let queue;
if (process.env.CONTROL) {
  const pairs = ids.flatMap((id) => (caught[id] ?? []).map((file) => [id, file]));
  const chosen = new Map();
  for (const [id, file] of pairs.toSorted((a, b) => (hash(...a) < hash(...b) ? -1 : 1)))
    if (!spoiled.has(id) && !chosen.has(file) && chosen.size < Number(process.env.CONTROL))
      chosen.set(file, id);
  for (const [file, id] of chosen) delete marks[id].marks[file];
  notes.push({ control: [...chosen] });
  queue = [...chosen.keys()];
} else
  queue = files
    .toSorted((a, b) => (hash("sweep", a) < hash("sweep", b) ? -1 : 1))
    .filter((_, index) => index % Number(parts) === Number(part));
const total = queue.length;

const save = () => writeFileSync(out, JSON.stringify({ total, notes, spoiled: [...spoiled], log }));

async function lane(root, name) {
  const originals = new Map();
  const planted = new Map();
  const textOf = (path) => {
    if (!originals.has(path)) originals.set(path, readFileSync(resolve(root, path), "utf8"));
    return originals.get(path);
  };
  /** Leaves exactly these faults in the checkout; returns those that overlap another one. */
  function plant(chosen) {
    const byFile = Map.groupBy(
      chosen.map((id) => faults.get(id)),
      ({ file }) => file,
    );
    const overlapping = [];
    for (const path of new Set([...planted.keys(), ...byFile.keys()])) {
      let text = textOf(path);
      let edge = Infinity;
      for (const fault of (byFile.get(path) ?? []).toSorted((a, b) => b.start - a.start)) {
        if (fault.end > edge) {
          overlapping.push(fault.id);
          continue;
        }
        if (textOf(path).slice(fault.start, fault.end) !== fault.from)
          throw new Error(`differs ${fault.id}`);
        text = text.slice(0, fault.start) + fault.to + text.slice(fault.end);
        edge = fault.start;
      }
      if (text === (planted.get(path) ?? textOf(path))) continue;
      writeFileSync(resolve(root, path), text);
      if (text === textOf(path)) planted.delete(path);
      else planted.set(path, text);
    }
    return overlapping;
  }
  const options = {
    report: resolve(process.env.RUNNER_TEMP, `sweep-${name}.json`),
    limit: SWEEP_LIMIT_S,
    workers: SWEEP_WORKERS,
  };
  const stateOf = async (file) => (await runTests(root, [file], options)).get(file);
  const bad = ({ state }) => state === "fail" || state === "hang";

  async function cutDown(file, chosen) {
    let left = chosen;
    while (left.length > 1) {
      const half = left.slice(0, left.length >> 1);
      const rest = left.slice(left.length >> 1);
      plant(half);
      if (bad(await stateOf(file))) left = half;
      else {
        plant(rest);
        if (!bad(await stateOf(file))) return { together: left };
        left = rest;
      }
    }
    plant(left);
    const ran = await failingThrice(root, [file], options);
    return { fault: left[0], states: ran.states[file], why: ran.why[file] };
  }

  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    const entry = { file };
    log.push(entry);
    if (Date.now() > until) {
      entry.state = "no time";
      continue;
    }
    let chosen = ids.filter((id) => marks[id].marks[file] === undefined && !spoiled.has(id));
    entry.holds = chosen.length;
    if (chosen.length === 0) {
      entry.state = "nothing holds";
      continue;
    }
    entry.misses = [];
    while (chosen.length > 0) {
      const overlapping = plant(chosen);
      let result = await stateOf(file);
      let planting = chosen.filter((id) => !overlapping.includes(id));
      if (!bad(result) && overlapping.length > 0) {
        plant(overlapping);
        result = await stateOf(file);
        planting = overlapping;
      }
      entry.state = result.state;
      if (!bad(result)) break;
      entry.why = result.why;
      plant([]);
      const states = (await passingThrice(root, [file], options))[file];
      entry.base = states;
      if (!states.every((state) => state === "pass")) {
        entry.state = "fails on the base too";
        break;
      }
      const found = await cutDown(file, planting);
      if (found.fault === undefined) {
        entry.state = "no single fault";
        entry.together = found.together;
        break;
      }
      if (found.states.length < ROUNDS || !found.states.every((state) => bad({ state }))) {
        entry.state = "unsteady";
        entry.found = found;
        break;
      }
      entry.misses.push(found);
      console.log("MISS", found.fault, file, found.why);
      const times = log.filter(({ misses }) => misses?.some(({ fault }) => fault === found.fault));
      if (times.length >= KNOWN_MISS_FILES) spoiled.add(found.fault);
      chosen = chosen.filter((id) => id !== found.fault);
    }
    save();
    if (log.length % 20 === 0) console.log(`${log.length} of ${total}`);
  }
  plant([]);
}
await Promise.all(roots.split(",").map((root, name) => lane(resolve(root), name)));
save();
const states = Object.groupBy(log, ({ state }) => state);
console.log(
  Object.entries(states)
    .map(([state, all]) => `${state} ${all.length}`)
    .join(", "),
);
if (process.env.CONTROL) {
  const found = log.filter(({ file, misses }) =>
    misses?.some(({ fault }) => notes[0].control.some(([f, id]) => f === file && id === fault)),
  );
  console.log(`control: ${found.length} of ${total} found`);
  if (found.length < total) process.exitCode = 1;
}
