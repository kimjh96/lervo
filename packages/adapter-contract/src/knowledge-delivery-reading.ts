// Knowledge delivery (ADR-0687, delivery): what a provider's pre-tool hook tells Lervo about a tool
// call, and how the provider takes Lervo's answer. Core chooses what to deliver; an adapter only
// classifies its provider's tool calls and declares the limits its provider has.

/** The consequential actions a tool call can run, as knowledge delivery selects rules for them. */
export const KNOWLEDGE_TOOL_ACTIONS = [
  "commit",
  "push",
  "merge",
  "claim",
  "pull_request",
  "review",
  "release",
  "assign",
] as const;
export type KnowledgeToolAction = (typeof KNOWLEDGE_TOOL_ACTIONS)[number];

/** What a tool call is about to do, as knowledge delivery selects rules for it. */
export type KnowledgeToolCall =
  /** Reads or searches these absolute paths, each a file or a directory. */
  | { readonly kind: "read"; readonly paths: readonly string[] }
  /** Writes these absolute paths. */
  | { readonly kind: "write"; readonly paths: readonly string[] }
  /**
   * Runs a consequential action: `git commit`, `git push`, `gh pr merge`, a Lervo claim, or one of
   * the actions of ADR-0729: a pull request opened or edited, a review, a release started, or work
   * handed to another agent.
   */
  | {
      readonly kind: "action";
      readonly action: KnowledgeToolAction;
      /**
       * A `git push` that tells Git to run no hook, such as with `--no-verify` (ADR-0704). The
       * pre-tool hook refuses it, so the push is checked on the host before it leaves.
       */
      readonly hooksSkipped?: true;
      /**
       * The pull request a `gh pr merge` names by number or URL (ADR-0712); absent when it names a
       * branch or nothing, so the current branch's pull request merges.
       */
      readonly pullRequest?: number;
      /** The branch a `gh pr merge` names instead of a number, as written (ADR-0725). */
      readonly branch?: string;
      /** A merge whose pull request cannot be told from the command, such as a GraphQL one. */
      readonly targetUnknown?: true;
      /** The repository a `gh pr merge` names with `--repo` or `-R`, as written, such as `owner/name`. */
      readonly repository?: string;
      /**
       * A review that posts to GitHub: `gh pr review`, `gh pr comment`, `gh issue comment`, or a
       * `gh api` post to a review or comment endpoint, never a verdict in a Lervo work record
       * (ADR-0743).
       */
      readonly githubPost?: true;
      /** The title a `gh pr create`, `gh pr edit`, or `gh api` call sets, as written (ADR-0743). */
      readonly title?: string;
      /**
       * A pull request whose title the call sets where Lervo cannot read it, such as a
       * `gh pr create --fill` or a `gh api --input` (ADR-0743).
       */
      readonly titleUnknown?: true;
    };

/**
 * One entry of a turn as the provider's transcript records it (ADR-0738): a text message the agent
 * wrote, or a tool call it made, by the tool's name and input. Tool output and anything the user,
 * a hook, or another agent wrote are never entries.
 */
export type KnowledgeTurnEntry =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "tool"; readonly toolName: string; readonly input: unknown };

/**
 * One tool call of a turn with the result the provider recorded for it, as the after-the-fact audit
 * of denied effects reads them (ADR-0761). A call with no recorded result is not one.
 */
export interface KnowledgeTurnToolResult {
  readonly toolName: string;
  readonly input: unknown;
  /** The directory the call ran in, as the transcript records it, or null when it does not. */
  readonly workingDirectory: string | null;
  /** The text the tool returned to the model, its parts joined by newlines. */
  readonly output: string;
  /**
   * False when the provider recorded that the call never ran: a hook or a permission refused it.
   * A call that ran and failed still ran.
   */
  readonly ran: boolean;
  /** When the call was recorded as made and as answered, as ISO times, or null when not recorded. */
  readonly calledAt: string | null;
  readonly answeredAt: string | null;
}

/**
 * A file one tool call surely wrote (ADR-0761): its file name, whether the call named it as a
 * path, and the text it wrote where the call shows it, else null.
 */
export type KnowledgeWrittenFile = {
  readonly name: string;
  readonly path: boolean;
  readonly content: string | null;
};

/** How a provider session can lose what it was told earlier. */
export type KnowledgeSessionStartSource = "startup" | "resume" | "clear" | "compact";

/** A provider's reading of its tool calls for knowledge delivery. */
export interface KnowledgeDeliveryReading {
  /**
   * The largest hook output the provider takes into the model's context whole; longer output is
   * cut or moved to a file.
   */
  readonly contextCharacterLimit: number;
  /** The tools the pre-tool hook sends, as the hook's matcher takes them, such as `Read|Bash`. */
  readonly knowledgeTools: string;
  /**
   * The session-start sources after which the model no longer holds what earlier hooks gave it,
   * so the session's delivered set empties (delivery, "Once per session"). `each_prompt` is a
   * provider with no observable signal: the set empties at every prompt and every start.
   */
  readonly contextResetSources: readonly KnowledgeSessionStartSource[] | "each_prompt";
  /**
   * What one tool call does, in order; empty for a call delivery has nothing to say about.
   * `written` are the files earlier calls of the same turn surely wrote, which the call's reading
   * reads where it runs one (ADR-0761); the pre-tool hook gives none.
   */
  toolCalls(
    toolName: string,
    input: unknown,
    workingDirectory: string,
    written?: readonly KnowledgeWrittenFile[],
  ): KnowledgeToolCall[];
  /**
   * The files one tool call surely writes, by file name, with the text it writes where the call
   * shows it whole, as a file tool's content or a shell `printf … > file`, else null (ADR-0761).
   * A file a later call of the same turn runs is read as that call's code. An edit that shows only
   * part of the file, such as a replaced string, gives that part: what runs is not wholly read,
   * but a `gh` the edit adds is. `earlier`, the files the turn's earlier calls wrote, are read
   * where the call runs one, so a file a script an earlier call wrote writes when it runs is one
   * this call writes too.
   */
  writtenFiles(
    toolName: string,
    input: unknown,
    earlier?: readonly KnowledgeWrittenFile[],
  ): KnowledgeWrittenFile[];
  /**
   * Every absolute path one tool call reaches, inside the checkout or not: the directory it runs
   * in, the paths its tool fields name, and the absolute or home paths of its shell words, with
   * `~` and `$HOME` read as `home` (ADR-0743). A rule about a directory reads it.
   */
  namedPaths(toolName: string, input: unknown, workingDirectory: string, home: string): string[];
  /**
   * The first code one tool call runs that Lervo cannot see, such as code fed to a shell on a
   * pipe, else the first text it cannot read as statements that names GitHub, such as Python code
   * that runs `gh`, or null (ADR-0743). A rule that denies a GitHub effect refuses such a call,
   * since it cannot tell the call stays clear of it. `written` is as for `toolCalls`: a file an
   * earlier call wrote whose text it did not show is code Lervo cannot see.
   */
  githubUnread(
    toolName: string,
    input: unknown,
    written?: readonly KnowledgeWrittenFile[],
  ): string | null;
  /**
   * Whether one tool call only reads GitHub: every statement it runs is a `gh` read, such as
   * `gh pr view` or a `GET` with `gh api`, or a text filter of one's output, and Lervo reads all of
   * it (ADR-0761). The audit of denied effects counts no URL such a call printed as posted.
   */
  githubReadsOnly(toolName: string, input: unknown): boolean;
  /**
   * The hook context the provider recorded as given to the model, from the transcript lines a
   * delivery was followed by. Output the provider cut or moved to a file is not returned, so a
   * rule found here reached the model whole (`provider_transcript_match`). Absent for a provider
   * whose transcript shows no hook context Lervo can read: its deliveries are never observed.
   */
  modelContexts?(transcriptLines: readonly string[]): string[];
  /**
   * The hook context the provider recorded as given to the model when a prompt arrived or a
   * session started, in `transcriptLines`, in order: what Lervo told the agent its turn starts
   * from, such as its open work, plan, and health and attention lines (ADR-0798). Context given
   * with a tool call is not returned. Absent for a provider whose transcript shows no hook context
   * Lervo can read: its turns are judged without it.
   */
  turnPromptContexts?(transcriptLines: readonly string[]): string[];
  /**
   * The agent's own text messages and tool calls in `transcriptLines`, in order (ADR-0738). The
   * lines are one turn's stretch of the transcript, from where its prompt was recorded; a line
   * that does not read contributes nothing. Absent for a provider whose transcript Lervo cannot
   * read: its turns are judged on their last message alone.
   */
  turnMessages?(transcriptLines: readonly string[]): KnowledgeTurnEntry[];
  /**
   * The agent's own tool calls in `transcriptLines` that have a recorded result, in the order the
   * calls were made, each with its result (ADR-0761). A subagent's calls are not the agent's.
   * Absent for a provider whose transcript records no tool output Lervo can read: its denied
   * effects are never audited, and the audit says so.
   */
  turnToolResults?(transcriptLines: readonly string[]): KnowledgeTurnToolResult[];
  /**
   * The provider's ID of the prompt that `transcriptLine` records as starting a turn, or null for
   * any other line: the agent's words, a tool result, a hook's feedback, a compaction summary, or
   * a subagent's line. A `Stop` that finds no open-turn marker names its turn by the last such
   * line and judges it from there (ADR-0738). Absent for a provider whose transcript does not show
   * where a turn's prompt is: such a turn is judged on its last message alone.
   */
  turnPrompt?(transcriptLine: string): string | null;
  /** The hook output that adds `context` to the model's context with the tool's result. */
  contextAnswer(context: string): string;
  /** The hook output that refuses the call with `reason`, which the model reads. */
  denyAnswer(reason: string): string;
  /**
   * How the pre-tool hook replaces a shell command before it runs (ADR-0717). Absent for a
   * provider that cannot replace one without skipping its own approval.
   */
  readonly shellRewrite?: ShellCommandRewrite;
}

/** A provider's way to run another shell command in place of the one a call asked for. */
export interface ShellCommandRewrite {
  /**
   * The shell command a call runs and how long the provider lets it run, or null for a call that
   * runs no shell command. `timeoutMs` is null for a call with no timeout, such as one in the
   * background.
   */
  shellCall(toolName: string, input: unknown): { command: string; timeoutMs: number | null } | null;
  /**
   * Why the provider would refuse the replaced command in `permissionMode`, the mode its hook
   * input names, or null when it runs it there. An unknown or absent mode is refused.
   */
  permissionRefusal(permissionMode: string | null): string | null;
  /**
   * The hook output that runs `command` in place of the call's own, adding `context` to the
   * model's context when it is not null, and leaving the permission decision to the provider.
   * The call's timeout grows by `waitMs`, as far as the provider allows, so the time the command
   * waits for its slot does not come out of the time it runs.
   */
  rewriteAnswer(input: unknown, command: string, context: string | null, waitMs: number): string;
}
