import type { TerminalCoverageReport } from "@lervo/diagnostics";

type KnowledgeUse = NonNullable<TerminalCoverageReport["reports"][number]["knowledgeUse"]>;

function injectedRules(injected: KnowledgeUse["rules"]["injected"]): string {
  const unobserved = injected.unobservedRuleIds?.length ?? 0;
  const seen =
    injected.status === "observed"
      ? `${injected.ruleIds.length} (transcript)`
      : `unknown (${injected.reason})`;
  return unobserved === 0 ? seen : `${seen}, ${unobserved} delivered but not observed`;
}

function knowledgeUse(use: KnowledgeUse): string[] {
  const { used } = use.rules;
  return [
    `injected-rules=${injectedRules(use.rules.injected)}`,
    `used-rules=${used.status === "stated" ? `${used.ruleIds.length} (stated by the agent)` : `unknown (${used.reason})`}`,
    `injected-documents=unknown (${use.documents.injected.reason})`,
    `used-documents=unknown (${use.documents.used.reason})`,
  ];
}

export function formatTerminalCoverageReport(report: TerminalCoverageReport): string {
  if (report.reports.length === 0) {
    return "No unmanaged terminal context observations were found.\n";
  }
  const lines = report.reports.map((item) => {
    const referenced =
      item.coverage.explicitReference.value === null
        ? item.coverage.explicitReference.reason
        : `${item.coverage.explicitReference.numerator}/${item.coverage.explicitReference.denominator}`;
    const queryProjection =
      item.resources.queryProjection.usage === null
        ? item.resources.queryProjection.reasonCode
        : `${item.resources.queryProjection.usage.totalTokens} tokens (${item.resources.queryProjection.status}: ${item.resources.queryProjection.reasonCode})`;
    const timing =
      item.stages.observations.length === 0
        ? item.stages.missingReasons.join(",")
        : item.stages.observations
            .map((observation) => {
              const total = observation.stages.find((stage) => stage.stageId === "total");
              return `${observation.hookEvent}=${total?.durationMs ?? "unknown"}ms`;
            })
            .join(",");
    return [
      `  ${item.provider} ${item.occurredAt}: prepared=${item.documents.length}`,
      `referenced=${referenced}`,
      `selected=${item.selectedCount ?? "unobserved"}`,
      `references=${item.referenceCount ?? "unobserved"}`,
      `path-mentions=${item.pathMentionCount ?? "unobserved"} (proxy)`,
      ...(item.knowledgeUse === undefined ? [] : knowledgeUse(item.knowledgeUse)),
      `completion=${item.completion.result}`,
      `whole-task=${item.resources.wholeTask.reasonCode}`,
      `query-projection=${queryProjection}`,
      `timing=${timing}`,
    ].join("; ");
  });
  return [
    `Unmanaged terminal context observations: ${report.reports.length}`,
    ...lines,
    "An injected rule was found in the provider's transcript; a used rule is one the agent said it applied.",
    "Managed delivery and internal use remain unsupported for direct provider execution.",
    "Path mentions are a reference proxy; they do not prove reading or reliance.",
    "Provider-reported usage is not billed cost.",
    "",
  ].join("\n");
}
