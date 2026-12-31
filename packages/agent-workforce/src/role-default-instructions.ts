// The instructions a team agent follows until the owner gives their own (pli_052e709f): a persona
// from its role's name and description, and whatever default instructions the repository gives
// every team agent in `.lervo/agent-defaults.json`, such as the language and register the owner
// is answered in. They are derived when read, never stored on the agent, so a registry stays
// readable by every release; and they are marked as defaults, never as the owner's words.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import type { AgentInstruction, AgentInstructionKind } from "./types.js";
import {
  agentInstructionBytes,
  MAXIMUM_AGENT_INSTRUCTION_BYTES,
  MAXIMUM_AGENT_INSTRUCTIONS,
  validAgentInstructionText,
} from "./agent-instruction-validation.js";

/** The repository's default instructions for every team agent, beside its roles. */
export const AGENT_DEFAULTS_PATH = ".lervo/agent-defaults.json";
const KINDS: readonly AgentInstructionKind[] = ["persona", "focus", "habit"];
/** A file larger than the whole instruction budget can hold nothing an agent would carry. */
const MAXIMUM_DEFAULTS_FILE_BYTES = 8 * 1024;

/** The part of a role's profile its persona is written from. */
export interface RoleDefaultSource {
  name?: string | undefined;
  description?: string | undefined;
}

/** One default instruction: its kind and text. */
export interface DefaultInstructionText {
  kind: AgentInstructionKind;
  text: string;
}

/** One instruction an agent follows: the owner's own, or a default. */
export interface EffectiveAgentInstruction {
  kind: AgentInstructionKind;
  text: string;
  byDefault: boolean;
}

/** The persona a role gives its agents. */
export function rolePersona(role: RoleDefaultSource): DefaultInstructionText[] {
  const name = role.name?.trim() ?? "";
  const description = role.description?.trim() ?? "";
  const text = [name === "" ? null : `You are the ${name}.`, description || null]
    .filter((part): part is string => part !== null)
    .join(" ");
  return text !== "" && validAgentInstructionText(text) ? [{ kind: "persona", text }] : [];
}

/**
 * The repository's default instructions for every team agent: `{ "schemaVersion": 1,
 * "instructions": [{ "kind", "text" }] }`. A repository without the file gives none. Any other file
 * that is not exactly that, cannot be read, or holds a text an instruction may not, rejects, so a
 * caller that judges by them never takes unread defaults for none (ADR-0852, section 3).
 */
export async function requireAgentDefaults(
  repositoryRoot: string,
): Promise<DefaultInstructionText[]> {
  let source: string;
  try {
    source = await readFile(resolve(repositoryRoot, AGENT_DEFAULTS_PATH), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const defaults = parsedAgentDefaults(source);
  if (defaults === null)
    throw new Error(`${AGENT_DEFAULTS_PATH} is not a readable default instruction file.`);
  return defaults;
}

/** The same defaults for what an agent is shown or given: a file that cannot be read gives none. */
export const readAgentDefaults = (repositoryRoot: string): Promise<DefaultInstructionText[]> =>
  requireAgentDefaults(repositoryRoot).catch(() => []);

/** The defaults `source` holds, or null when it is not exactly a default instruction file. */
function parsedAgentDefaults(source: string): DefaultInstructionText[] | null {
  if (Buffer.byteLength(source) > MAXIMUM_DEFAULTS_FILE_BYTES) return null;
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    return null;
  }
  const file = value as { schemaVersion?: unknown; instructions?: unknown } | null;
  if (
    file === null ||
    typeof file !== "object" ||
    file.schemaVersion !== 1 ||
    !Array.isArray(file.instructions) ||
    file.instructions.length > MAXIMUM_AGENT_INSTRUCTIONS
  )
    return null;
  const items = file.instructions as { kind?: unknown; text?: unknown }[];
  return items.every(
    (item) =>
      item !== null &&
      typeof item === "object" &&
      KINDS.includes(item.kind as AgentInstructionKind) &&
      validAgentInstructionText(item.text),
  )
    ? items.map((item) => ({ kind: item.kind as AgentInstructionKind, text: item.text as string }))
    : null;
}

/**
 * The instructions an agent follows: all of the owner's, then each default in the order given, for
 * a kind the owner gave none of, while they fit the count and byte budget. The owner's instruction
 * of a kind replaces the defaults of that kind, and a default never displaces one of the owner's.
 * Callers give the repository's defaults before the role's persona, so a long role description
 * never pushes out what the repository set, such as the owner's language.
 */
export function effectiveAgentInstructions(
  owners: readonly AgentInstruction[] | undefined,
  defaults: readonly DefaultInstructionText[],
): EffectiveAgentInstruction[] {
  const given = new Set((owners ?? []).map((item) => item.kind));
  const result: EffectiveAgentInstruction[] = (owners ?? []).map(({ kind, text }) => ({
    kind,
    text,
    byDefault: false,
  }));
  for (const item of defaults) {
    if (given.has(item.kind)) continue;
    const next = [...result, { ...item, byDefault: true }];
    if (
      next.length <= MAXIMUM_AGENT_INSTRUCTIONS &&
      agentInstructionBytes(next) <= MAXIMUM_AGENT_INSTRUCTION_BYTES
    )
      result.push({ ...item, byDefault: true });
  }
  return result;
}
