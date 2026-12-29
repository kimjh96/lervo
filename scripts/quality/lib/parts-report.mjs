// What the author reads after the parts were tried (ADR-1090): every count with what it leaves out.
import { OUTCOME, REASON, reasonWords } from "./trial-answers.mjs";

const minutes = (ms) => `${(ms / 60_000).toFixed(1)} min`;

const having = (results, outcome) =>
  results.flatMap(({ file, tried }) =>
    tried.filter((one) => one.outcome === outcome).map((one) => ({ file, ...one })),
  );

const placeOf = ({ file, part, reason }) =>
  `  ${file}:${part.line} ${part.how}: ${part.was}${reason === undefined ? "" : ` (${reasonWords(reason)})`}`;

const listed = (title, lines) => (lines.length === 0 ? [] : [title, ...lines]);

export function partsReport({ results, files, notInGit, ms }) {
  const total = files.reduce((sum, { parts }) => sum + parts.length, 0);
  const tried = results.reduce((sum, result) => sum + result.tried.length, 0);
  const [left, endless, unknown] = [OUTCOME.left, OUTCOME.endless, OUTCOME.unknown].map((outcome) =>
    having(results, outcome),
  );
  const noticed = tried - left.length - endless.length - unknown.length;
  const reached = new Map(results.map((result) => [result.file, result]));
  const incomplete = files.flatMap(({ file, parts, leftOut }) => {
    const result = reached.get(file);
    const missed = parts.length - (result?.tried.length ?? 0);
    const why = result === undefined ? { code: REASON.notReached } : result.reason;
    return [
      ...(missed === 0
        ? []
        : [`  ${file}: ${missed} of ${parts.length} not tried, ${reasonWords(why)}`]),
      ...(leftOut === 0 ? [] : [`  ${file}: ${leftOut} more test files name it and did not run`]),
    ];
  });
  return [
    `${total} removable parts in ${files.length} changed files; tried ${tried} in ${minutes(ms)}: ` +
      `${noticed} noticed by a test, ${left.length} left, ${endless.length} did not end, ` +
      `${unknown.length} unknown; ${total - tried} not tried.`,
    ...listed("Left: no test that ran noticed the part was gone.", left.map(placeOf)),
    ...listed("Did not end: the tests ran on without the part.", endless.map(placeOf)),
    ...listed("Unknown: the run gave no answer.", unknown.map(placeOf)),
    ...listed("Not looked at whole:", incomplete),
    ...listed(
      "Test files set aside, because they cannot tell a missing part:",
      results.flatMap(({ file, setAside }) =>
        setAside.map(({ test, reason }) => `  ${test}, for ${file}: ${reasonWords(reason)}`),
      ),
    ),
    ...listed(
      "Not in Git yet, so not looked at:",
      notInGit.map((path) => `  ${path}`),
    ),
    "",
  ].join("\n");
}
