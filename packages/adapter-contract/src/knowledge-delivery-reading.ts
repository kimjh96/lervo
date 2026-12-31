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
  | {
      readonly kind: "write";
      readonly paths: readonly string[];
      /**
       * The call may write, and these are the paths it names (ADR-0860): it runs a program whose
       * writes Lervo does not model, so the call selects the rules for an edit as any write does,
       * but none of its paths counts as written.
       */
      readonly possible?: true;
    }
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
      /** The absolute directory it runs in, when that is not the call's working directory. */
      readonly directory?: string;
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
    };

/**
 * One tool call as the turn judgment reads it (ADR-0808). The judge reads the call itself, not a
 * classification of it, so what the call did is judged against each rule's words.
 */
export interface KnowledgeTurnCall {
  /**
   * The tool's name and its input as the agent wrote it, such as a shell command whole. Only the
   * file content a file tool writes is left out; its path fields stay.
   */
  readonly text: string;
  /**
   * The call only reads or writes the files its path fields name, so it runs no action. Any
   * other call, a shell command or a tool Lervo does not know, may run any action.
   */
  readonly filesOnly: boolean;
}

/**
 * One entry of a turn as the provider's transcript records it (ADR-0738): a text message the agent
 * wrote, or a tool call it made, by the tool's name and input. Tool output and anything the user,
 * a hook, or another agent wrote are never entries. `line` is the position, in the lines read, of
 * the line the entry starts on, so a judgment can say where in the transcript a break was written
 * (ADR-0854); a message the provider wrote over several lines starts on its first.
 *
 * `retold` marks a message whose wording is the provider's: the person was shown it as the agent's,
 * and it says what the agent said, but the transcript does not hold the agent's own words. It can
 * tell whom a message named; it can never show how the agent speaks.
 */
export type KnowledgeTurnEntry =
  | {
      readonly kind: "text";
      readonly text: string;
      readonly line: number;
      readonly retold?: true;
    }
  | {
      readonly kind: "tool";
      readonly toolName: string;
      readonly input: unknown;
      readonly line: number;
    };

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
  /**
   * Whether the provider marked the result as an error, such as a file too large to read or a
   * refused call, or null when the provider marks no error on this kind of result.
   */
  readonly error: boolean | null;
  /** When the call was recorded as made and as answered, as ISO times, or null when not recorded. */
  readonly calledAt: string | null;
  readonly answeredAt: string | null;
}

/**
 * How a provider session can lose what it was told earlier. `fork` starts a new session with the
 * context another one ended with (ADR-1168).
 */
export type KnowledgeSessionStartSource = "startup" | "resume" | "clear" | "compact" | "fork";

/** A provider's reading of its tool calls for knowledge delivery. */
export interface KnowledgeDeliveryReading {
  /**
   * The largest hook output the provider takes into the model's context whole; longer output is
   * cut or moved to a file.
   */
  readonly contextCharacterLimit: number;
  /**
   * The longest hook answer the provider was seen to show the model whole, or null where no run has
   * shown one. `contextCharacterLimit` is Lervo's own bound and may be lower.
   */
  readonly wholeAnswerCharacters: number | null;
  /** The tools the pre-tool hook sends, as the hook's matcher takes them, such as `Read|Bash`. */
  readonly knowledgeTools: string;
  /**
   * The session-start sources after which the model no longer holds what earlier hooks gave it,
   * so the session's delivered set empties (delivery, "Once per session"). `each_prompt` is a
   * provider with no observable signal: the set empties at every prompt and every start.
   */
  readonly contextResetSources: readonly KnowledgeSessionStartSource[] | "each_prompt";
  /**
   * Whether the provider adds what the hook before a compaction prints to its own instructions for
   * the summary. False for a provider that does not, or where no run has shown it.
   */
  readonly compactionTakesInstruction: boolean;
  /**
   * Whether the provider itself wrote all of `prompt`, to tell the agent that work it left running
   * has ended: what a tool's result would have said, and nobody's words. Absent for a provider
   * that sends no such prompt, or where no run has shown one.
   */
  providerNotice?(prompt: string): boolean;
  /**
   * The provider process whose hook has `environment`, or null when it names none. A clear keeps the
   * process and changes the session's ID, while a provider that an agent starts is another process
   * with the same inherited variables (ADR-1099). Absent for a provider that never tells.
   */
  sessionProcess?(environment: Readonly<Record<string, string | undefined>>): string | null;
  /**
   * The byte offset at which the transcript at `path` holds the session's own lines, after those
   * the provider copied from the session it continues; 0 when it copied none, and null when the
   * transcript cannot say. Absent for a provider that copies none.
   */
  ownLinesStart?(path: string): Promise<number | null>;
  /**
   * What one tool call does, in order, read from its direct statements; empty for a call delivery
   * has nothing to say about. What another program the call runs does is not read (ADR-0808).
   */
  toolCalls(toolName: string, input: unknown, workingDirectory: string): KnowledgeToolCall[];
  /** One tool call of a turn as the turn judgment reads it (ADR-0808). */
  turnCall(toolName: string, input: unknown): KnowledgeTurnCall;
  /**
   * Whether the call's recorded result shows the text of the files its read names. A refused call,
   * an error result, and a result that shows only their names, a count, or matching lines do not:
   * those files are referenced, not loaded (ADR-0852, section 5).
   */
  textShown(call: KnowledgeTurnToolResult): boolean;
  /**
   * Every absolute path one tool call reaches by its structured fields: the directory it runs in,
   * and the paths a file tool's path fields, a search's pattern, or a patch's file headers name,
   * with `~` read as `home`. A shell command's text is never read for paths (ADR-0808). A rule
   * about a directory reads it.
   */
  namedPaths(toolName: string, input: unknown, workingDirectory: string, home: string): string[];
  /**
   * The hook text the provider recorded as given to the model, from the transcript lines a delivery
   * was followed by: context a hook added, and the reason a hook held a call for. Each line is read
   * alone, so its place says when the model received it. Output the provider cut or moved to a file
   * is not returned, so a rule found here reached the model whole (`provider_transcript_match`).
   * Absent for a provider whose transcript shows no hook context Lervo can read: its deliveries are
   * never observed.
   */
  modelContexts?(transcriptLines: readonly string[]): string[];
  /**
   * Those of `modelContexts` that a hook gave for a prompt (ADR-0931). Absent for a provider whose
   * transcript does not tell: what ends a prompt's answer is then never observed.
   */
  promptContexts?(transcriptLines: readonly string[]): string[];
  /**
   * Whether `transcriptLines` record something the session's own model wrote, not a subagent's. It
   * follows every context the model was given for the prompts it answers, so those prompts are
   * settled once it shows (ADR-0931). Absent for a provider whose transcript does not tell.
   */
  modelReplied?(transcriptLines: readonly string[]): boolean;
  /**
   * The tool use IDs of the calls whose result `transcriptLines` record, a held or failed call's as
   * well. What a pre-tool hook gave the model for a call is recorded no later than that call's
   * result, so a delivery made for the call is settled once the result shows (ADR-0900). Absent for
   * a provider whose transcript does not name the call a result answers.
   */
  answeredCalls?(transcriptLines: readonly string[]): string[];
  /**
   * The transcript that records the calls of the session's subagent `subagentId`, beside the
   * session's own at `transcriptPath`, or that path itself when it already is the subagent's;
   * null when the two do not name one. Absent for a provider
   * that records a subagent's calls in the session's transcript, or nowhere Lervo can read.
   */
  subagentTranscript?(transcriptPath: string, subagentId: string): string | null;
  /**
   * The agent's own text messages and tool calls in `transcriptLines`, in order (ADR-0738). The
   * lines are one turn's stretch of the transcript, from where its prompt was recorded; a line
   * that does not read contributes nothing. A line that gives nothing when read alone gives nothing
   * among others either, so a caller may leave it out and keep a long turn within memory. Absent for a provider whose transcript Lervo cannot
   * read: its turns are judged on their last message alone.
   */
  turnMessages?(transcriptLines: readonly string[]): KnowledgeTurnEntry[];
  /**
   * When `transcriptLine` says it was recorded, in milliseconds since the epoch, or null for a line
   * that says no time or does not read (ADR-0877). It places what the agent did outside the
   * transcript, such as a work record it wrote, among the turn's lines. A provider that has
   * `turnMessages` has it too: without it, none of the turn's work records would be judged.
   */
  lineTime?(transcriptLine: string): number | null;
  /**
   * A reader of one turn's stretch of the transcript, given in order as parts of whole lines. Each
   * part returns the agent's own tool calls whose result that part records, in the order the calls
   * were made, each with its result (ADR-0761); a call answered in a later part is kept until then.
   * So any split of the stretch returns the same results in the same order as the whole, which lets
   * a turn's file steps be read in bounded chunks (ADR-0852). A subagent's calls are not the
   * agent's. Absent for a provider whose transcript records no tool output Lervo can read: its
   * denied effects are never audited, and the audit says so.
   */
  turnToolResultReader?(): (transcriptLines: readonly string[]) => KnowledgeTurnToolResult[];
  /**
   * The provider's ID of the prompt that `transcriptLine` records as starting a turn, or null for
   * any other line: the agent's words, a tool result, a hook's feedback, a compaction summary, or
   * a subagent's line. A `Stop` that finds no open-turn marker names its turn by the last such
   * line and judges it from there (ADR-0738). Absent for a provider whose transcript does not show
   * where a turn's prompt is: such a turn is judged on its last message alone.
   */
  turnPrompt?(transcriptLine: string): string | null;
  /**
   * The words of a line that `turnPrompt` names as a turn's prompt, without what is no text; null
   * for any other line. A provider that has `turnPrompt` has it too.
   */
  turnPromptText?(transcriptLine: string): string | null;
  /** The hook output that adds `context` to the model's context with the tool's result. */
  contextAnswer(context: string): string;
  /**
   * The output of a hook the provider runs once after the tool calls of one reply, adding `context`
   * after everything the calls' own hooks added (ADR-1075). Absent for a provider with no such hook.
   */
  batchAnswer?(context: string): string;
  /** The hook output that refuses the call with `reason`, which the model reads. */
  denyAnswer(reason: string): string;
  /**
   * `answer`, one of this reading's answers that let the call run, made to end the turn before the
   * model's next call with `reason`, which the provider shows (ADR-1076). The calls the model made
   * beside this one still run to their end and keep their results. Absent for a provider whose hook
   * cannot do that.
   */
  pausingAnswer?(answer: string, reason: string): string;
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
