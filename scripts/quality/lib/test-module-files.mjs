import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

/** The file in `directory` that holds exactly `code`, written only when no run wrote it before. */
async function fileOf(directory, code) {
  const file = resolve(directory, createHash("sha256").update(code).digest("hex"));
  if (existsSync(file)) return file;
  // Another run may read or write the same file now, so it appears under its name only when whole.
  const partial = `${file}.${process.pid}`;
  await writeFile(partial, code);
  await rename(partial, file);
  return file;
}

/**
 * Hands Vitest's workers each transformed module as a file named by its content. Vitest's main
 * process otherwise writes every module of every run to a new file. A result that names a file is
 * one Vitest passes on as it is, and the worker reads the module there.
 */
export async function shareModuleFiles(project, directory) {
  await mkdir(directory, { recursive: true });
  const server = project.vitenode;
  const fetchResult = server.fetchResult.bind(server);
  const files = new Map();
  server.fetchResult = async (id, transformMode) => {
    const result = await fetchResult(id, transformMode);
    if (result.externalize || result.code == null) return result;
    if (!files.has(result.code)) files.set(result.code, fileOf(directory, result.code));
    return { ...result, id: await files.get(result.code) };
  };
}
