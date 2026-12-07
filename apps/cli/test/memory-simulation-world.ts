// The world a simulated six-month run of agent memory plays out in (ADR-0726, "Simulated long
// use"): the agents, the areas of the repository each works on, which areas' lessons help and which
// never do, and the commits on `main` that delete areas and add new ones. Seeded, so a run repeats.
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);
const DAY_MS = 86_400_000;
/** A Monday, so simulated weeks start where the growth check's weeks start. */
export const SIMULATION_START = Date.UTC(2027, 0, 4);

/** A small deterministic generator, so a run can be repeated by its seed. */
export function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export interface Area {
  /** The directory the area's files live in, which names the lesson's subject. */
  readonly directory: string;
  readonly files: readonly string[];
  /** Whether a lesson here changes what the agent does, so it acknowledges the lesson's text. */
  readonly useful: boolean;
  alive: boolean;
  lessons: number;
}

export interface SimulatedAgent {
  readonly index: number;
  readonly agentId: string;
  readonly workspaceId: string;
  readonly areas: Area[];
  /** The decision documents the agent has written, oldest first; each reverses the one before. */
  readonly choices: string[];
  added: number;
}

export interface Work {
  readonly agent: SimulatedAgent;
  readonly files: readonly string[];
  /** The area the work is in, or null for a read of a decision document. */
  readonly area: Area | null;
}

// Words no record title uses, so a lesson never reads as a restated record.
const WORDS = (
  "cache queue lease ledger fold digest index token budget writer reader handle " +
  "retry deadline socket stream buffer worker anchor branch commit merge rebase " +
  "schema event payload notice journal cursor page batch window counter limit " +
  "header footer layout render frame focus motion signal parser lexer bundle " +
  "module import export adapter provider session transcript prompt answer hook"
).split(" ");

const hex = (value: number, length: number) => value.toString(16).padStart(length, "0");

export class SimulationWorld {
  readonly agents: SimulatedAgent[];
  readonly next: () => number;
  #commits = 0;

  constructor(
    readonly root: string,
    seed: number,
    agentCount: number,
  ) {
    this.next = random(seed);
    this.agents = Array.from({ length: agentCount }, (_, index) => ({
      index,
      agentId: `agt_${hex(index + 1, 24)}`,
      workspaceId: `wsp_${hex(index + 1, 24)}`,
      areas: [],
      choices: [],
      added: 0,
    }));
  }

  pick<T>(values: readonly T[]): T {
    return values[Math.floor(this.next() * values.length)]!;
  }

  /** The moment `minutes` into simulated day `day`. */
  at(day: number, minutes: number): Date {
    return new Date(SIMULATION_START + day * DAY_MS + minutes * 60_000);
  }

  /** A lesson of about `length` characters that says something, never the record's words. */
  lesson(length: number): string {
    const words: string[] = [];
    while (words.join(" ").length < length) words.push(this.pick(WORDS));
    return `${words.join(" ")}.`;
  }

  /** Six areas per agent, at least one whose lessons never help and three whose lessons do. */
  async seed(): Promise<void> {
    for (const agent of this.agents)
      for (let count = 0; count < 6; count += 1)
        await this.#addArea(agent, count < 3 ? true : count === 3 ? false : this.next() < 2 / 3);
    await this.#commit("seed the areas");
  }

  /** Each week, about half the agents lose an area on `main` and start a new one. */
  async churn(): Promise<{ deleted: Area[] }> {
    const deleted: Area[] = [];
    for (const agent of this.agents) {
      if (this.next() >= 0.5) continue;
      const alive = agent.areas.filter((area) => area.alive);
      const gone = this.pick(alive);
      gone.alive = false;
      deleted.push(gone);
      await execute("git", ["-C", this.root, "rm", "-r", "-q", gone.directory]);
      await this.#addArea(agent, this.next() < 2 / 3);
    }
    await this.#commit("churn the areas");
    return { deleted };
  }

  /** A new decision document, which the agent's next decision entry is about. */
  async choose(agent: SimulatedAgent): Promise<string> {
    const path = `packages/p${agent.index}/docs/choice-${agent.choices.length}.md`;
    await this.#write(path);
    agent.choices.push(path);
    await this.#commit("add a decision");
    return path;
  }

  /** One piece of work: mostly in a live area, sometimes a read of a decision document. */
  work(agent: SimulatedAgent): Work {
    if (agent.choices.length > 0 && this.next() < 0.1)
      // Mostly the current decision; sometimes an older one, whose entry a later one reversed.
      return {
        agent,
        area: null,
        files: [this.next() < 0.7 ? agent.choices.at(-1)! : this.pick(agent.choices)],
      };
    const area = this.pick(agent.areas.filter((candidate) => candidate.alive));
    const files = [...new Set([this.pick(area.files), this.pick(area.files)])];
    return { agent, area, files };
  }

  /** Whether a lesson subject is in an area of the agent whose lessons help. */
  usefulSubject(agent: SimulatedAgent, subject: string): boolean {
    const area = agent.areas.find((candidate) => candidate.directory === subject);
    return area === undefined ? subject.startsWith(`p${agent.index}/choice-`) : area.useful;
  }

  async #addArea(agent: SimulatedAgent, useful: boolean): Promise<void> {
    const directory = `packages/p${agent.index}/src/area${agent.added}`;
    agent.added += 1;
    const files = [0, 1, 2].map((file) => `${directory}/f${file}.ts`);
    for (const file of files) await this.#write(file);
    agent.areas.push({ directory, files, useful, alive: true, lessons: 0 });
  }

  async #write(path: string): Promise<void> {
    const file = resolve(this.root, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, `// ${path}\n`);
  }

  async #commit(message: string): Promise<void> {
    this.#commits += 1;
    await execute("git", ["-C", this.root, "add", "-A", "packages"]);
    await execute("git", [
      "-C",
      this.root,
      "-c",
      "user.name=T",
      "-c",
      "user.email=t@lervo.invalid",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      `${message} ${this.#commits}`,
    ]);
  }
}
