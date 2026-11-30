// The core link's side of the list watch (core link, "List changes"): one watch per link, and
// the `core.changed` line each change writes.
import { CommandFailure } from "./command-error-output.js";
import type { ListChange, ListChangeWatch } from "./core-link-list-changes.js";

/** The link's one watch, however often the session host asks for it. */
export class ListChangeLink {
  private watch: ListChangeWatch | null = null;

  constructor(
    private readonly start: ((report: (change: ListChange) => void) => ListChangeWatch) | undefined,
    private readonly write: (line: string) => void,
  ) {}

  /** Answers `changes.watch` once every source is armed, so no change after the answer is lost. */
  async watching(): Promise<object> {
    if (this.start === undefined)
      throw new CommandFailure("command_unsupported", "This core watches no lists.");
    this.watch ??= this.start((change) =>
      this.write(JSON.stringify({ kind: "core.changed", ...change })),
    );
    await this.watch.ready;
    return {};
  }

  stop(): void {
    this.watch?.stop();
    this.watch = null;
  }
}
