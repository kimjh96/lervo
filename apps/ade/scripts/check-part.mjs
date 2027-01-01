// Which scenes of a browser check one run plays. A check whose scenes take longer than one CI job
// should last runs in parts, `--part=1/2` and `--part=2/2`, beside each other in its job (ADR-1183).
// The scenes are dealt out in turn, so every scene is in exactly one part however many there are,
// and scenes that belong together, and take alike long, spread over the parts.

const PART = /^--part=([1-9]\d*)\/([1-9]\d*)$/u;

/** The part `args` ask for, or null for a run of every scene. */
export function partAsked(args) {
  const asked = args.filter((arg) => arg.startsWith("--part"));
  if (asked.length === 0) return null;
  const [, part, of] = (asked.length === 1 ? PART.exec(asked[0]) : null) ?? [];
  if (part === undefined || Number(part) > Number(of))
    throw new Error(`a part reads --part=1/2, not ${asked.join(" ")}`);
  return { part: Number(part), of: Number(of) };
}

/** The entries of `entries` in `asked`: every one without a part. A part without any is refused. */
export function entriesOfPart(entries, asked) {
  if (asked === null) return entries;
  const chosen = entries.filter((_, index) => index % asked.of === asked.part - 1);
  if (chosen.length === 0)
    throw new Error(`part ${asked.part}/${asked.of} of ${entries.length} scenes holds none`);
  return chosen;
}

/** The named scenes of `checks` this run plays, by its arguments. A run of a part says how many. */
export function scenesToRun(checks, args = process.argv.slice(2)) {
  const all = Object.entries(checks);
  const asked = partAsked(args);
  const scenes = entriesOfPart(all, asked);
  if (asked !== null)
    process.stdout.write(
      `part ${asked.part}/${asked.of}: ${scenes.length} of ${all.length} scenes\n`,
    );
  return scenes;
}
