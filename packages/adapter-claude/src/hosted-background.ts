// Claude Code's background work in a native conversation (Lervo ADE sessions, "In background").
// Claude Code reports it with a `system` line of subtype `background_tasks_changed`, whose `tasks`
// name every background task running at that moment: a `run_in_background` command, a subagent,
// or a monitor. Each report replaces the one before, and the last task ending reports an empty
// list. Observed with Claude Code 2.1.330 on 2026-12-01. A monitor's `task_type` is a command's,
// `local_bash`; what tells it apart is the tool call its `task_started` line names, which follows
// the report. Observed with Claude Code 2.1.358 on 2026-12-29 (pli_e19d6d6a).
import type { HostedBackgroundKind, HostedBackgroundTask } from "@lervo/adapter-contract";

import { blocks, type Line } from "./hosted-stream-lines.js";
import { asRecord } from "./normalization-utils.js";

const MAX_TASKS = 32;
const MAX_DESCRIPTION = 200;
const MAX_ID = 128;

/** The most tool calls and tasks remembered as a monitor's: far more than one session runs. */
const MAX_MONITORS = 256;
/** The tool whose call starts a monitor. */
const MONITOR_TOOL = "Monitor";

/** Claude Code's `task_type` values, by the kind Lervo shows; any other is `other`. */
const KINDS: Readonly<Record<string, HostedBackgroundKind>> = {
  local_bash: "command",
  local_agent: "subagent",
  remote_agent: "subagent",
};

/** The provider's current background tasks, and whether a report changed them. */
export class ClaudeBackgroundTasks {
  /**
   * What the last report named; null before any. A decoder also opens while the provider runs, after
   * the resident process started again, so its first report is news even when it names no task.
   */
  private tasks: readonly HostedBackgroundTask[] | null = null;
  private changed = false;
  /** The `Monitor` calls whose task has not started yet, and the tasks they started. */
  private readonly monitorCalls = new Set<string>();
  private readonly monitors = new Set<string>();

  constructor(private readonly now: () => number) {}

  /** Takes a line of the main conversation: a report, a monitor's call, or the task it started. */
  observe(line: Line): void {
    if (line.type === "assistant") this.called(blocks(line));
    else if (line.type !== "system") return;
    else if (line.subtype === "background_tasks_changed") this.report(line.tasks);
    else if (line.subtype === "task_started") this.started(line.task_id, line.tool_use_id);
  }

  private called(content: readonly Line[]): void {
    for (const { type, name, id } of content)
      if (type === "tool_use" && name === MONITOR_TOOL && typeof id === "string")
        remember(this.monitorCalls, id);
  }

  /** The report that names the task came just before, as a command, so its kind changes here. */
  private started(taskId: unknown, callId: unknown): void {
    if (typeof taskId !== "string" || typeof callId !== "string") return;
    if (!this.monitorCalls.delete(callId)) return;
    const id = taskId.slice(0, MAX_ID);
    remember(this.monitors, id);
    if (this.tasks?.some((task) => task.id === id) !== true) return;
    this.tasks = this.tasks.map((task) => (task.id === id ? { ...task, kind: "monitor" } : task));
    this.changed = true;
  }

  /** Takes a `background_tasks_changed` report's `tasks`; a malformed report changes nothing. */
  private report(tasks: unknown): void {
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
        kind: this.monitors.has(id) ? "monitor" : (KINDS[type] ?? "other"),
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

/** Adds to a bounded set, which forgets its oldest first. */
function remember(set: Set<string>, id: string): void {
  set.add(id);
  if (set.size > MAX_MONITORS) set.delete(set.values().next().value!);
}
