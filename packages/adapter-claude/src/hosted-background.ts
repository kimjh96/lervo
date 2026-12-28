// Claude Code's background work in a native conversation (Lervo ADE sessions, "In background").
// Claude Code reports it with a `system` line of subtype `background_tasks_changed`, whose `tasks`
// name every background task running at that moment: a `run_in_background` command, a subagent,
// or a monitor. Each report replaces the one before, and the last task ending reports an empty
// list. Observed with Claude Code 2.1.330 on 2026-12-01.
import type { HostedBackgroundKind, HostedBackgroundTask } from "@lervo/adapter-contract";

import { asRecord } from "./normalization-utils.js";

const MAX_TASKS = 32;
const MAX_DESCRIPTION = 200;
const MAX_ID = 128;

/** Claude Code's `task_type` values, by the kind Lervo shows; any other is `other`. */
const KINDS: Readonly<Record<string, HostedBackgroundKind>> = {
  local_bash: "command",
  local_agent: "subagent",
  remote_agent: "subagent",
  monitor: "monitor",
};

/** The provider's current background tasks, and whether a report changed them. */
export class ClaudeBackgroundTasks {
  /**
   * What the last report named; null before any. A decoder also opens while the provider runs, after
   * the resident process started again, so its first report is news even when it names no task.
   */
  private tasks: readonly HostedBackgroundTask[] | null = null;
  private changed = false;

  constructor(private readonly now: () => number) {}

  /** Takes a `background_tasks_changed` report's `tasks`; a malformed report changes nothing. */
  report(tasks: unknown): void {
    if (!Array.isArray(tasks)) return;
    const seen = new Map(this.tasks?.map((task) => [task.id, task.startedAtMs]));
    const next: HostedBackgroundTask[] = [];
    for (const entry of tasks) {
      const task = asRecord(entry);
      const id = typeof task?.task_id === "string" ? task.task_id.slice(0, MAX_ID) : "";
      if (id === "" || next.some((known) => known.id === id)) continue;
      const type = typeof task?.task_type === "string" ? task.task_type : "";
      const description = typeof task?.description === "string" ? task.description : "";
      next.push({
        id,
        kind: KINDS[type] ?? "other",
        description: description.slice(0, MAX_DESCRIPTION),
        startedAtMs: seen.get(id) ?? this.now(),
      });
      if (next.length === MAX_TASKS) break;
    }
    const last = this.tasks;
    const same =
      next.length === last?.length &&
      next.every((task, index) => {
        const before = last[index];
        return before?.id === task.id && before.description === task.description;
      });
    this.tasks = next;
    if (!same) this.changed = true;
  }

  /** Every task running now, when a report changed them since the last call; null otherwise. */
  take(): readonly HostedBackgroundTask[] | null {
    if (!this.changed) return null;
    this.changed = false;
    return this.tasks;
  }
}
