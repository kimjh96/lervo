// The Claude Code transcript lines a knowledge observer reads, written as Claude Code writes them.
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

const line = (record: unknown) => `${JSON.stringify(record)}\n`;

/** A line that holds no context and no call's result. */
export const otherRecord = line({ type: "user", message: "ran" });

/** The context a hook added, as the model received it. */
export const contextRecord = (content: string, hookEvent = "PreToolUse") =>
  line({
    type: "attachment",
    attachment: { type: "hook_additional_context", hookEvent, content: [content] },
  });

/** The context a prompt's hook added. */
export const promptContextRecord = (content: string) => contextRecord(content, "UserPromptSubmit");

/** What the model wrote back. */
export const replyRecord = line({
  type: "assistant",
  message: { role: "assistant", content: [{ type: "text", text: "Done." }] },
});

/** The result of the call `id`, which follows every context hooks added for the call. */
export const resultRecord = (id = "toolu_Read") =>
  line({
    type: "user",
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: id, content: "ran" }],
    },
  });

/** A call `id` that a hook added `content` for, and its result. */
export const shownCall = (content: string, id = "toolu_Read") =>
  `${contextRecord(content)}${resultRecord(id)}`;

/** A call a pre-tool hook held: its result is the reason the model received. */
export const heldCallRecord = (reason: string, id = "toolu_Bash") =>
  line({
    type: "user",
    message: {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: id,
          is_error: true,
          content: `PreToolUse:Bash hook error: ${reason}`,
        },
      ],
    },
    toolDenialKind: "permission-rule",
  });

/** An empty transcript of `session-1`, outside the checkout as a provider keeps it. */
export async function transcript(): Promise<string> {
  const path = resolve(
    await mkdtemp(resolve(tmpdir(), "lervo-observe-transcript-")),
    "session-1.jsonl",
  );
  await writeFile(path, "");
  return path;
}
