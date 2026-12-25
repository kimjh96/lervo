/**
 * Joins the search's branches into one order by reciprocal rank, counting documents: a document
 * given to the index as several sources takes one place in each branch and one in the result.
 */
const RRF_RANK_CONSTANT = 60;
const RRF_SCORE_SCALE = 1_000_000;
const RRF_WINDOW = 100;

export interface RankedSource {
  sourceIndex: number;
  score: number;
}

export interface WeightedBranch {
  ranks: RankedSource[];
  weight: number;
}

/** Which sources a search leaves out, and which ones count together as one document. */
export interface LexicalV2SearchScope {
  /** Sources withheld from the search, such as historical documents. */
  excludeSourceIds?: ReadonlySet<string>;
  /** The document each source is part of; a source it does not name is a document of its own. */
  documentOf?: ReadonlyMap<string, string>;
}

export class RankFusion {
  constructor(
    private readonly sources: readonly { readonly sourceId: string; readonly key: string }[],
    private readonly scope: LexicalV2SearchScope,
  ) {}

  private documentOf(sourceIndex: number): string {
    const { sourceId, key } = this.sources[sourceIndex]!;
    return this.scope.documentOf?.get(sourceId) ?? key;
  }

  /**
   * A branch's best ranks, one per document. Withheld sources and a document's further parts take
   * no place, so neither can push another document out of the search.
   */
  window(sorted: readonly RankedSource[]): RankedSource[] {
    const { excludeSourceIds, documentOf } = this.scope;
    if (excludeSourceIds === undefined && documentOf === undefined)
      return sorted.slice(0, RRF_WINDOW);
    const window: RankedSource[] = [];
    const documents = new Set<string>();
    for (const item of sorted) {
      if (window.length === RRF_WINDOW) break;
      if (excludeSourceIds?.has(this.sources[item.sourceIndex]!.sourceId)) continue;
      const document = this.documentOf(item.sourceIndex);
      if (documents.has(document)) continue;
      documents.add(document);
      window.push(item);
    }
    return window;
  }

  /** The joined score of each document, held by its source in the first branch that ranks it. */
  fuse(branches: readonly WeightedBranch[]): RankedSource[] {
    const fused = new Map<string, RankedSource>();
    for (const branch of branches) {
      branch.ranks.forEach(({ sourceIndex }, index) => {
        const contribution = Math.floor(
          (branch.weight * RRF_SCORE_SCALE) / (RRF_RANK_CONSTANT + index + 1),
        );
        const document = this.documentOf(sourceIndex);
        const known = fused.get(document) ?? { sourceIndex, score: 0 };
        fused.set(document, { ...known, score: known.score + contribution });
      });
    }
    return [...fused.values()];
  }
}
