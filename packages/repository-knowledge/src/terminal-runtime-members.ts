import { readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { canonicalJson, sha256 } from "./integrity.js";
import { safeOptionalBytes } from "./terminal-integration-files.js";
import type { TerminalRuntimeMember } from "./terminal-integration-contract.js";
import { RepositoryKnowledgeError } from "./types.js";

/** The banner line naming the members a runtime loads beside itself (ADR-0857). */
const MEMBERS_LINE = "// Validator members: ";
/** ADR-0503 bounds the schema catalog at 1,024 schemas, one member each. */
const MAXIMUM_MEMBERS = 1024;
/** The largest generated validator member is about 460 KB. */
const MAXIMUM_MEMBER_BYTES = 4 * 1024 * 1024;
const MEMBER_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
/** What a runtime directory holds besides its members. */
const RUNTIME_ENTRIES = new Set(["runtime-v2.mjs", "runtime-v2.json", "native"]);

function invalid(): never {
  throw new RepositoryKnowledgeError(
    "knowledge_source_unsafe",
    "The terminal runtime members are invalid.",
  );
}

function validMembers(members: readonly TerminalRuntimeMember[]): boolean {
  const paths = members.map(({ path }) => path);
  return (
    members.length <= MAXIMUM_MEMBERS &&
    new Set(paths).size === paths.length &&
    members.every(
      ({ path, content }) =>
        MEMBER_NAME.test(path) &&
        !RUNTIME_ENTRIES.has(path) &&
        content.byteLength > 0 &&
        content.byteLength <= MAXIMUM_MEMBER_BYTES,
    )
  );
}

/** One hash over every member's name and bytes, whatever order they come in. */
export function terminalRuntimeMembersDigest(members: readonly TerminalRuntimeMember[]): string {
  if (!validMembers(members)) invalid();
  return sha256(
    canonicalJson(
      members
        .map(({ path, content }) => [path, sha256(content)])
        .sort(([left], [right]) => (left! < right! ? -1 : 1)),
    ),
  );
}

/** The banner line a runtime built with these members carries under its first line. */
export function terminalRuntimeMembersBanner(members: readonly TerminalRuntimeMember[]): string {
  return `${MEMBERS_LINE}${terminalRuntimeMembersDigest(members)}`;
}

/** The digest a runtime's banner declares, or null for a runtime that loads no members. */
function declaredMembersDigest(runtimeContent: string): string | null {
  for (const line of runtimeContent.slice(0, 1024).split("\n").slice(1, 4))
    if (line.startsWith(MEMBERS_LINE)) return line.slice(MEMBERS_LINE.length);
  return null;
}

/** Whether these are exactly the members the runtime declares: none, or the declared set. */
export function terminalRuntimeMembersMatch(
  runtimeContent: string,
  members: readonly TerminalRuntimeMember[],
): boolean {
  const declared = declaredMembersDigest(runtimeContent);
  if (declared === null) return members.length === 0;
  return validMembers(members) && terminalRuntimeMembersDigest(members) === declared;
}

/** Every file in a runtime directory other than the runtime, its manifest and native assets. */
export async function readTerminalRuntimeMembers(root: string): Promise<TerminalRuntimeMember[]> {
  const names = (await readdir(root)).filter((name) => !RUNTIME_ENTRIES.has(name)).sort();
  if (names.length > MAXIMUM_MEMBERS || names.some((name) => !MEMBER_NAME.test(name))) invalid();
  const members: TerminalRuntimeMember[] = [];
  for (const path of names) {
    const content = await safeOptionalBytes(resolve(root, path), MAXIMUM_MEMBER_BYTES);
    if (content === null) invalid();
    members.push({ path, content });
  }
  return members;
}
