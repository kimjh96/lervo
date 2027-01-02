"use strict";

const {
  fromEntries,
  SafeMap,
  SafeSet,
  stringify,
  toText,
} = require("./ci-test-input-intrinsics.cjs");
const { CI_TEST_FACT, CI_TEST_RECORD_LISTS } = require("./ci-test-input-record-form.cjs");

/**
 * One process's bounded observation (ADR-0565). Records hold repository-relative paths, package
 * keys, counts and closed codes only: never file contents, environment values or credentials.
 * Reaching a bound sets `truncated`, which the ledger treats as an incomplete module graph.
 */
const CI_TEST_INPUT_RECORD_SCHEMA = 2;

const maximumPaths = 50_000;
const maximumSamples = 64;
const maximumChildren = 2_000;
const maximumArgumentLength = 160;
const maximumArguments = 8;

/**
 * The bounded tail of a command line, which names a process or a child for a reader.
 */
const ciTestInvocation = (args) =>
  args.slice(-maximumArguments).map((argument) => toText(argument).slice(0, maximumArgumentLength));

/** Lists that keep only examples of what the counts hold in full. */
const sampled = new SafeSet(["host", "external"]);

class CiTestInputRecord {
  #lists = fromEntries(CI_TEST_RECORD_LISTS.map((name) => [name, new SafeSet()]));
  #listings = new SafeMap();
  #writesDropped = false;
  #children = [];
  #collapsed = new SafeMap();
  #counts = {
    temporary: 0,
    host: 0,
    loopback: 0,
    localSocket: 0,
    external: 0,
    clockNow: 0,
    clockConstruct: 0,
    clockUnattributed: 0,
    childrenDropped: 0,
  };
  #pending = new SafeMap();
  #unresolved = new SafeSet();
  #truncated = false;
  #journal;

  /**
   * `journal(fact)` is told every new fact that decides a closure, before the observed call goes on
   * (ADR-1229). Without it the record is whole only once its process ended.
   */
  constructor(identity, journal = () => {}) {
    this.identity = identity;
    this.file = null;
    this.#journal = journal;
  }

  #truncate() {
    if (this.#truncated) return;
    this.#truncated = true;
    this.#journal([CI_TEST_FACT.truncated]);
  }

  #add(name, value) {
    const list = this.#lists[name];
    if (list.has(value)) return;
    if (sampled.has(name) ? list.size >= maximumSamples : list.size >= maximumPaths) {
      if (!sampled.has(name)) this.#truncate();
      return;
    }
    list.add(value);
    this.#journal([name, value]);
  }

  /**
   * Records one classified path. `access` is `read`, `probe`, `list` (with `recursive` true, false
   * or `"unknown"`), `tree` or `write`. Read paths stay pending until `resolve`, so observing a call
   * never inspects its result. A write is recorded at once: repository paths and dependency keys
   * that any process changes make every other file's closure that touches them uncertain.
   */
  path({ kind, path }, access, absolute, recursive = false) {
    if (access === "write") {
      const key = kind === "git" ? `.git:${path}` : path;
      if (kind !== "repository" && kind !== "git" && kind !== "dependency") return;
      if (!this.#lists.writes.has(key) && this.#lists.writes.size >= maximumPaths)
        this.#writesDropped = true;
      this.#add("writes", key);
      return;
    }
    if (kind === "temporary") this.#counts.temporary += 1;
    else if (kind === "host") {
      this.#counts.host += 1;
      this.#add("host", path);
    } else if (kind === "dependency") this.#add("dependencies", path);
    else if (kind === "repository" || kind === "git") {
      const key = kind === "git" ? `.git:${path}` : path;
      let entry = this.#pending.get(key);
      if (entry === undefined) {
        if (this.#pending.size >= maximumPaths) {
          this.#truncate();
          return;
        }
        entry = { absolute, kind, accesses: new SafeSet() };
        this.#pending.set(key, entry);
      }
      const accesses =
        access !== "list"
          ? [access]
          : recursive === "unknown"
            ? ["list", "listRecursive"]
            : [recursive === true ? "listRecursive" : "list"];
      for (const each of accesses) {
        if (!entry.accesses.has(each)) this.#unresolved.add(key);
        entry.accesses.add(each);
      }
    }
  }

  /**
   * Resolves pending paths against the filesystem as it is now: `exists(absolute)` and
   * `list(absolute, recursive)`, which returns a listing digest. A path that is gone is absent.
   * Plain and recursive listings are kept apart, because their digests mean different things.
   */
  resolve({ exists, list }) {
    for (const key of this.#unresolved) {
      const entry = this.#pending.get(key);
      this.#unresolved.delete(key);
      if (!exists(entry.absolute)) {
        this.#add("absent", key);
        continue;
      }
      if (this.#lists.absent.delete(key)) this.#journal([CI_TEST_FACT.present, key]);
      if (entry.accesses.has("tree")) this.#add("trees", key);
      if (entry.accesses.has("read") || entry.accesses.has("probe")) this.#add("inputs", key);
      if (entry.accesses.has("read")) this.#add("reads", key);
      for (const [access, kind] of [
        ["list", "plain"],
        ["listRecursive", "recursive"],
      ]) {
        if (!entry.accesses.has(access)) continue;
        if (entry.kind === "git") this.#add("inputs", key);
        else {
          const listing = this.#listings.get(key) ?? {};
          listing[kind] = list(entry.absolute, kind === "recursive");
          this.#listings.set(key, listing);
          this.#journal([CI_TEST_FACT.listing, key, kind, listing[kind]]);
        }
      }
    }
  }

  /** Records a module path that a loader observed without a filesystem read, such as vite-node. */
  module({ kind, path }) {
    if (kind === "repository") this.#add("modules", path);
    else this.path({ kind, path }, "read");
  }

  /** A child is about to start: a synchronous call ends only with it, and its starter may not. */
  childStarting(command) {
    this.#journal([CI_TEST_FACT.childStarting, command]);
  }

  /**
   * A child that cannot have its own record, because it never started or has no recorder, needs no
   * PID to be matched, so identical ones collapse into one entry with a count.
   */
  child({ command, args, cwd, pid, inherited, idle, failed, bootstrap, startedAt }) {
    this.#journal([CI_TEST_FACT.childStarted, command]);
    const entry = {
      command,
      args: ciTestInvocation(args),
      cwd,
      pid: pid ?? null,
      inherited,
      idle,
      failed,
      bootstrap,
      count: 1,
    };
    const collapsible = !inherited || failed;
    const key = collapsible ? stringify({ ...entry, pid: null }) : null;
    // Wall-clock start in milliseconds; a collapsed entry keeps the first, which is the earliest.
    entry.startedAt = startedAt ?? null;
    if (key !== null && this.#collapsed.has(key)) {
      this.#collapsed.get(key).count += 1;
      return;
    }
    if (this.#children.length >= maximumChildren) {
      this.#counts.childrenDropped += 1;
      this.#truncate();
      return;
    }
    if (key !== null) {
      entry.pid = null;
      this.#collapsed.set(key, entry);
    }
    this.#children.push(entry);
    this.#journal([CI_TEST_FACT.child, entry]);
  }

  /** A thread this process started, by its number; `null` is one whose number is not known. */
  thread(id) {
    this.#add("threads", id);
  }

  connection(kind, endpoint) {
    if (kind === "external") {
      this.#counts.external += 1;
      this.#add("external", endpoint);
    } else if (kind === "loopback") this.#counts.loopback += 1;
    else this.#counts.localSocket += 1;
  }

  clock(kind) {
    if (kind === "now") this.#counts.clockNow += 1;
    else if (kind === "construct") this.#counts.clockConstruct += 1;
    else this.#counts.clockUnattributed += 1;
  }

  note(code) {
    this.#add("notes", code);
  }

  toJSON() {
    return {
      schemaVersion: CI_TEST_INPUT_RECORD_SCHEMA,
      ...this.identity,
      file: this.file,
      ...fromEntries(CI_TEST_RECORD_LISTS.map((name) => [name, [...this.#lists[name]].sort()])),
      listings: fromEntries([...this.#listings].sort(([left], [right]) => (left < right ? -1 : 1))),
      writesDropped: this.#writesDropped,
      children: this.#children,
      counts: { ...this.#counts },
      truncated: this.#truncated,
    };
  }
}

module.exports = { CiTestInputRecord, ciTestInvocation };
