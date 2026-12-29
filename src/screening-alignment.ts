/**
 * Pairwise sequence alignment primitives used by the screening engine.
 *
 * @module screening-alignment
 *
 * The screening engine can optionally refine k-mer based matches with a
 * local alignment score. {@link SmithWatermanAligner} implements the
 * Smith-Waterman algorithm with a simple match/mismatch/gap scoring scheme.
 *
 * This module is intentionally algorithm-focused and dependency-free so it can
 * be injected into {@link evaluateSequence} through the `settings.alignment`
 * option without coupling the engine to a specific alignment implementation.
 *
 * Conventions:
 * - All inputs are upper-cased before alignment, so the aligner is
 *   case-insensitive.
 * - Inputs are not validated against an alphabet: any character is aligned
 *   literally, and two identical characters count as a match.
 * - Scores are non-negative (Smith-Waterman local alignment).
 * - `identity` is reported as a fraction in `[0, 1]`.
 * - Implementations must be deterministic and must not mutate their inputs.
 * - All public APIs are pure and free of side effects: they neither read nor
 *   write any shared or global state.
 *
 * Performance characteristics and benchmark baselines are documented in
 * `docs/engine-benchmarks.md`.
 *
 * Invariants (verified by `scripts/test-screening-alignment.test.ts` and
 * `scripts/test-fuzz-screening.test.ts`):
 * - `score >= 0` for any input.
 * - `0 <= identity <= 1`.
 * - `alignedQuery.length === alignedReference.length`.
 * - Empty query or empty reference yields `score === 0` and empty alignment
 *   strings.
 *
 * @see scripts/test-fuzz-screening.test.ts for randomized property-based coverage
 *   of score, identity and alignment bounds.
 *
 * Usage example:
 * ```ts
 * import { SmithWatermanAligner } from './screening-alignment'
 *
 * const aligner = new SmithWatermanAligner()
 * const result = aligner.align('ACGTACGT', 'ACGTACGT')
 * // result.score > 0, result.identity === 1
 * ```
 */

/**
 * Result of aligning a query sequence against a reference sequence.
 */
export interface AlignmentResult {
  /** Raw local-alignment score (sum of match/mismatch/gap contributions). Always >= 0. */
  score: number
  /** Identical non-gap columns divided by total aligned length (including gaps), in `[0, 1]`. */
  identity: number
  /** Query sequence rendered with `-` gap characters inserted by the alignment. */
  alignedQuery: string
  /** Reference sequence rendered with `-` gap characters inserted by the alignment. */
  alignedReference: string
}

/**
 * Abstraction over a pairwise sequence aligner.
 *
 * Implementations are injected into {@link evaluateSequence} through the
 * `settings.alignment` option so the engine stays decoupled from a specific
 * alignment algorithm. Implementations must be deterministic and must not mutate
 * their inputs.
 */
export interface AlignmentEngine {
  /**
   * Align `query` against `reference` and return the resulting score, identity
   * and gapped sequences.
   *
   * @param query - Query sequence (DNA/RNA bases; case-insensitive).
   * @param reference - Reference sequence (DNA/RNA bases; case-insensitive).
   * @returns Alignment score, identity and the two gapped alignment strings.
   */
  align(query: string, reference: string): AlignmentResult
}

/**
 * Score awarded for a matching base pair.
 *
 * A positive value rewards identical bases and drives the local alignment.
 */
const matchScore = 2
/**
 * Penalty applied for a mismatched base pair.
 *
 * Negative but smaller in magnitude than {@link gapScore}'s contribution to
 * two gaps, so a mismatch is preferred over opening two gaps.
 */
const mismatchScore = -1
/**
 * Penalty applied for opening/extending a gap.
 *
 * Linear gap penalty: every gap character costs {@link gapScore}.
 */
const gapScore = -2

/**
 * Local (Smith-Waterman) sequence aligner.
 *
 * Computes the optimal local alignment between two sequences using dynamic
 * programming over an `(query length + 1) x (reference length + 1)` matrix.
 * Scoring is fixed at match +2, mismatch -1 and gap -2 (linear gap penalty).
 * Both inputs are upper-cased before alignment, so the aligner is
 * case-insensitive.
 *
 * Complexity: O(m * n) time and O(m * n) memory, where `m` and `n` are the
 * input lengths. Empty inputs are handled without allocating a full matrix
 * beyond the single border row/column and yield a zero score.
 *
 * The returned `identity` is the number of identical, non-gap columns divided
 * by the total aligned length (including gaps), or 0 when no alignment exists.
 *
 * Traceback tie-breaking order is diagonal (match/mismatch), then vertical (gap
 * in the reference), then horizontal (gap in the query), which keeps results
 * stable and reproducible across runs.
 *
 * Performance: O(m * n) time and memory. For long sequences prefer bounding
 * the query/reference windows before invoking the aligner.
 */
export class SmithWatermanAligner implements AlignmentEngine {
  /**
   * Align `query` to `reference` and return the best local alignment.
   *
   * The algorithm zeroes out negative scores (local alignment), then traces
   * back from the highest-scoring cell until the score drops to zero.
   *
   * @param query - Query sequence (DNA/RNA bases; case-insensitive).
   * @param reference - Reference sequence (DNA/RNA bases; case-insensitive).
   * @returns Alignment score, identity and the two gapped alignment strings.
   * @example
   * ```ts
   * const aligner = new SmithWatermanAligner()
   * const { score, identity } = aligner.align('ACGT', 'ACGT')
   * // score > 0, identity === 1
   * ```
   * @remarks This method is pure: it does not mutate `query` or `reference`
   * and produces deterministic output for identical inputs.
   */
  align(query: string, reference: string): AlignmentResult {
    const q = query.toUpperCase()
    const r = reference.toUpperCase()
    const rows = q.length + 1
    const cols = r.length + 1
    // Dynamic-programming matrix; row 0 / column 0 are the zero-score borders
    // that seed the local alignment (no global prefix is forced).
    // Allocated as a full (rows x cols) grid so traceback can walk back
    // through any cell; memory cost is O(rows * cols).
    const matrix: number[][] = Array.from({ length: rows }, () => Array(cols).fill(0))

    let maxScore = 0
    let maxI = 0
    let maxJ = 0

    // Fill the matrix and track the highest-scoring cell, which is the end of
    // the best local alignment.
    for (let i = 1; i < rows; i += 1) {
      for (let j = 1; j < cols; j += 1) {
        const match = matrix[i - 1][j - 1] + (q[i - 1] === r[j - 1] ? matchScore : mismatchScore)
        const deleteGap = matrix[i - 1][j] + gapScore
        const insertGap = matrix[i][j - 1] + gapScore
        matrix[i][j] = Math.max(0, match, deleteGap, insertGap)

        if (matrix[i][j] > maxScore) {
          maxScore = matrix[i][j]
          maxI = i
          maxJ = j
        }
      }
    }

    // Traceback from the highest-scoring cell until the score drops to zero.
    // At each step prefer diagonal (match/mismatch), then vertical (gap in
    // reference), then horizontal (gap in query).
    let alignedQuery = ''
    let alignedReference = ''
    let i = maxI
    let j = maxJ

    while (i > 0 && j > 0 && matrix[i][j] > 0) {
      const current = matrix[i][j]
      const diagonal = matrix[i - 1][j - 1]
      const up = matrix[i - 1][j]

      if (current === diagonal + (q[i - 1] === r[j - 1] ? matchScore : mismatchScore)) {
        alignedQuery = q[i - 1] + alignedQuery
        alignedReference = r[j - 1] + alignedReference
        i -= 1
        j -= 1
      } else if (current === up + gapScore) {
        alignedQuery = q[i - 1] + alignedQuery
        alignedReference = '-' + alignedReference
        i -= 1
      } else {
        alignedQuery = '-' + alignedQuery
        alignedReference = r[j - 1] + alignedReference
        j -= 1
      }
    }

    // Identity = identical non-gap columns / total aligned length (including gaps),
    // so gaps in either sequence reduce identity. Empty alignments yield 0.
    const matches = alignedQuery.split('').filter((base, index) => base === alignedReference[index] && base !== '-').length
    const identity = alignedQuery.length > 0 ? matches / alignedQuery.length : 0

    return {
      score: maxScore,
      identity,
      alignedQuery,
      alignedReference,
    }
  }
}
