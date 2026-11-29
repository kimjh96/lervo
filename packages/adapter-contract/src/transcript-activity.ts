/**
 * Where a provider writes a running turn's activity besides the session's main transcript, such as
 * the transcripts of subagents the turn delegated to. The strategy only derives paths from the
 * transcript path; the caller reads them, bounded, and never parses their content (ADR-0675).
 */
export interface TranscriptActivityStrategy {
  readonly provider: "codex" | "claude";
  /**
   * Directories whose files the same session writes while one of its turns runs. A file written
   * in any of them is activity of the session's open turn. Empty when the provider writes none.
   */
  activityDirectories(transcriptPath: string): readonly string[];
}
