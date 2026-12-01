import { lstat, readdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { parse } from "yaml";

// Lervo writes owner rules here and applies them by the exact bytes it recorded, so Prettier must
// not reformat them (.prettierignore). This check keeps their structure honest instead.
const directory = "docs/instructions/generated";
const ruleFile = /^rule_[a-f0-9]{24}\.md$/u;
const maximumRuleBytes = 8 * 1024;

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function frontmatter(content) {
  const lines = content.split("\n");
  if (lines[0] !== "---") return null;
  const end = lines.indexOf("---", 1);
  if (end < 0) return null;
  return { yaml: lines.slice(1, end).join("\n"), body: lines.slice(end + 1) };
}

async function problemsOf(name) {
  if (!ruleFile.test(name)) return [`${name}: the file name is not rule_<24 hex>.md`];
  const path = resolve(repositoryRoot, directory, name);
  const status = await lstat(path);
  if (!status.isFile()) return [`${name}: not a regular file`];
  if (status.size > maximumRuleBytes) return [`${name}: larger than ${maximumRuleBytes} bytes`];
  const parts = frontmatter(await readFile(path, "utf8"));
  if (parts === null) return [`${name}: no frontmatter`];
  let metadata;
  try {
    metadata = parse(parts.yaml);
  } catch {
    return [`${name}: the frontmatter is not YAML`];
  }
  const instruction = metadata?.lervo?.durableInstruction;
  const problems = [];
  if (instruction?.schemaVersion !== 1)
    problems.push(`${name}: lervo.durableInstruction.schemaVersion is not 1`);
  if (`${instruction?.ruleId}.md` !== name)
    problems.push(`${name}: lervo.durableInstruction.ruleId does not match the file name`);
  if (typeof instruction?.authority !== "string" || instruction.authority === "")
    problems.push(`${name}: lervo.durableInstruction.authority is missing`);
  const heading = parts.body.find((line) => line.trim() !== "");
  if (heading === undefined || !heading.startsWith("# ") || heading.slice(2).trim() === "")
    problems.push(`${name}: the first line after the frontmatter is not an H1 title`);
  return problems;
}

// ADR-0687 (migration.md, B1): once the policy names `knowledge.authority: store`, owner rules live
// in the Lervo store and a file here is read by no one, so any file fails. Before that, a missing
// folder fails instead of reading as zero rules.
async function knowledgeAuthority() {
  try {
    const policy = parse(
      await readFile(resolve(repositoryRoot, ".lervo/knowledge/policy.yaml"), "utf8"),
    );
    return policy?.knowledge?.authority === "store" ? "store" : "repository";
  } catch (error) {
    if (error?.code === "ENOENT") return "repository";
    throw error;
  }
}

const authority = await knowledgeAuthority();
let names;
try {
  names = (await readdir(resolve(repositoryRoot, directory))).sort();
} catch (error) {
  if (error?.code !== "ENOENT") throw error;
  names = null;
}
if (authority === "store") {
  if (names !== null && names.length > 0) {
    process.stderr.write(
      `Owner rules are in the Lervo store (knowledge.authority: store); remove ${directory}/:\n${names.map((name) => `  - ${name}`).join("\n")}\n`,
    );
    process.exitCode = 1;
  } else process.stdout.write("Owner rules are in the Lervo store; the repository holds none.\n");
  process.exit();
}
if (names === null) {
  process.stderr.write(
    `${directory}/ is missing while this repository holds its owner rules (knowledge.authority: repository).\n`,
  );
  process.exit(1);
}
const problems = (await Promise.all(names.map(problemsOf))).flat();
if (problems.length > 0) {
  process.stderr.write(
    `Generated owner rules are malformed (${problems.length}):\n${problems.map((line) => `  - ${line}`).join("\n")}\n`,
  );
  process.exitCode = 1;
} else {
  process.stdout.write(`Generated owner rules are well formed (${names.length} files).\n`);
}
