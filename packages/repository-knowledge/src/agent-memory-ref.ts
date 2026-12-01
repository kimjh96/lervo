/**
 * The references an agent memory entry names as evidence, anchors, or what closes it (ADR-0693):
 * `commit:<sha>`, `pr:[<owner>/<repo>#]<n>[@<sha>]`, `plan:<pli_…>`, `tag:<name>`, and
 * `file:<path>`. The agent's command and turn capture read the same grammar.
 */
export type AgentMemoryRef =
  | { kind: "commit"; sha: string }
  | { kind: "pull_request"; repository: string | null; number: number; commit?: string }
  | { kind: "plan_item"; itemId: string }
  | { kind: "tag"; name: string }
  | { kind: "file"; path: string };

const PULL_REQUEST = /^(?:([\w.-]+\/[\w.-]+)#)?(\d{1,7})(?:@([0-9a-f]{7,40}))?$/iu;

/** The reference `value` names, or null when it is not one Lervo reads. */
export function parseAgentMemoryRef(value: string): AgentMemoryRef | null {
  const colon = value.indexOf(":");
  if (colon < 0) return null;
  const prefix = value.slice(0, colon);
  const rest = value.slice(colon + 1);
  switch (prefix) {
    case "commit":
      return /^[0-9a-f]{7,40}$/iu.test(rest) ? { kind: "commit", sha: rest.toLowerCase() } : null;
    case "pr": {
      const match = PULL_REQUEST.exec(rest);
      if (match === null) return null;
      return {
        kind: "pull_request",
        repository: match[1] ?? null,
        number: Number(match[2]),
        ...(match[3] === undefined ? {} : { commit: match[3].toLowerCase() }),
      };
    }
    case "plan":
      return /^pli_[0-9a-f]{24}$/u.test(rest) ? { kind: "plan_item", itemId: rest } : null;
    case "tag":
      return /^[\w.-]{1,128}$/u.test(rest) ? { kind: "tag", name: rest } : null;
    case "file":
      return rest === "" ? null : { kind: "file", path: rest };
    default:
      return null;
  }
}
