/** Each reason a hook's arguments or input are refused (ADR-0635), in words. */
const TERMINAL_HOOK_INPUT_PROBLEMS = {
  hook_provider_unsupported: "--provider must be codex or claude.",
  hook_contract_unsupported: "Unsupported terminal integration contract.",
  hook_handler_conflict:
    "A hook handler claims, delivers knowledge, ends with the rules for every reply, or observes.",
  hook_handler_mismatch:
    "Only the claim, knowledge, every-reply, and observation handlers answer a tool call.",
  hook_observation_handler_required: "Only the observation handler answers PostToolUse.",
  hook_every_reply_handler_required: "Only the every-reply handler answers PostToolBatch.",
  hook_input_unavailable: "Provider hook input is unavailable.",
  hook_input_empty: "The provider sent no hook input.",
  hook_input_not_json: "The provider hook input is not JSON.",
  hook_input_too_large: "Hook input exceeds the bounded input limit.",
  hook_event_unsupported: "Unsupported provider hook event.",
  hook_session_invalid: "The provider session coordinate is missing or invalid.",
  hook_tool_name_invalid: "The provider tool name is missing or invalid.",
  hook_turn_invalid: "The provider turn coordinate is invalid.",
  hook_prompt_missing: "The prompt is missing.",
  hook_stop_state_invalid: "The provider Stop continuation state is invalid.",
  hook_completion_invalid: "The provider completion message is invalid.",
} as const;

/** The hook's arguments or input were refused; the code says which check refused them. */
export class TerminalHookInputError extends Error {
  constructor(
    readonly code: keyof typeof TERMINAL_HOOK_INPUT_PROBLEMS,
    options?: ErrorOptions,
  ) {
    super(TERMINAL_HOOK_INPUT_PROBLEMS[code], options);
    this.name = "TerminalHookInputError";
  }
}
