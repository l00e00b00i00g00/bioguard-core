export const localScreeningEngineVersion = 'bioguard-local-kmer/1.0.0'
export const maxSequenceCharacters = 900_000
export const maxSyncSequenceCharacters = 50_000
const maxIndexedKmers = 1_000_000
const iupacBases = /^[ACGTRYSWKMBDHVN]+$/

function isCanonicalKmer(kmer: string): boolean {
  for (let i = 0; i < kmer.length; i += 1) {
    const c = kmer.charCodeAt(i)
    if (c !== 65 && c !== 67 && c !== 71 && c !== 84) return false
  }
  return true
}

function countAmbiguousBases(sequence: string): number {
  let ambiguous = 0
  for (let i = 0; i < sequence.length; i += 1) {
    const c = sequence.charCodeAt(i)
    if (c !== 65 && c !== 67 && c !== 71 && c !== 84) ambiguous += 1
  }
  return ambiguous
}

import type { AlignmentEngine } from './screening-alignment'

export type SequenceFormat = 'fasta' | 'raw'
export type ScreeningSourceKind = 'validated' | 'public' | 'synthetic'
export type ReferenceDisposition = 'block' | 'review'
export type ScreeningDecision = 'APPROVED' | 'REJECTED' | 'FLAGGED_FOR_REVIEW'

export type SequenceInputErrorCode = 'INVALID_SEQUENCE' | 'UNSUPPORTED_FASTA'

export class SequenceInputError extends Error {
  constructor(readonly code: SequenceInputErrorCode) {
    super(code)
    this.name = 'SequenceInputError'
  }
}

export interface NormalizedSequence {
  sequence: string
  length: number
  ambiguousBaseCount: number
}

export interface ScreeningProfile {
  windowLength: number
  reviewThreshold: number
  blockThreshold: number
  policyVersion: string
  jurisdiction: string
}

export interface ScreeningReferenceRecord {
  id?: string
  sequence: string
  disposition: ReferenceDisposition
}

export interface ScreeningReferenceSource {
  kind: ScreeningSourceKind
  name: string
  version: string
  records: ScreeningReferenceRecord[]
}

export type ScreeningReasonCode =
  | 'NO_REFERENCE_MATCH'
  | 'MATCH_REQUIRES_REVIEW'
  | 'RESTRICTED_MATCH_REQUIRES_REVIEW'
  | 'RESTRICTED_MATCH_BLOCKED'
  | 'AMBIGUOUS_BASES'
  | 'SEQUENCE_TOO_SHORT'

export interface ScreeningMatch {
  referenceId: string
  sourceKind: ScreeningSourceKind
  disposition: ReferenceDisposition
  score: number
  matchedWindows: number
  queryCoverage: number
  referenceCoverage: number
  queryOffsets: number[]
  strands: Array<'forward' | 'reverse'>
  approximate: boolean
  alignmentScore?: number
}

export interface ScreeningResult {
  decision: ScreeningDecision
  reasonCode: ScreeningReasonCode
  score: number
  matchedSourceKinds: ScreeningSourceKind[]
  matches: ScreeningMatch[]
}

interface IndexedReference {
  referenceId: string
  sourceKind: ScreeningSourceKind
  disposition: ReferenceDisposition
  windowCount: number
  sequence: string
}

export interface ScreeningPosting {
  referenceIndex: number
  strand: 'forward' | 'reverse'
}

export interface ScreeningIndex {
  profile: ScreeningProfile
  engineReference: string
  postings: Map<string, ScreeningPosting[]>
  references: IndexedReference[]
}

export function normalizeSequence(value: string, format: SequenceFormat): NormalizedSequence {
  const input = value.replace(/^\uFEFF/, '')
  let sequence = ''

  if (format === 'fasta') {
    const lines = input.replace(/\r\n?/g, '\n').split('\n')
    let headerCount = 0
    let sawHeader = false
    const sequenceLines: string[] = []

    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed) continue

      if (trimmed.startsWith('>')) {
        headerCount += 1
        if (headerCount > 1 || trimmed.length === 1) {
          throw new SequenceInputError('UNSUPPORTED_FASTA')
        }
        sawHeader = true
        continue
      }

      if (!sawHeader) throw new SequenceInputError('UNSUPPORTED_FASTA')
      sequenceLines.push(trimmed.replace(/\s+/g, ''))
    }

    if (headerCount !== 1) throw new SequenceInputError('UNSUPPORTED_FASTA')
    sequence = sequenceLines.join('')
  } else {
    sequence = input.replace(/\s+/g, '')
  }

  sequence = sequence.toUpperCase().replaceAll('U', 'T')
  if (
    sequence.length === 0
    || sequence.length > maxSequenceCharacters
    || !iupacBases.test(sequence)
  ) {
    throw new SequenceInputError('INVALID_SEQUENCE')
  }

  const ambiguousBaseCount = countAmbiguousBases(sequence)
  return { sequence, length: sequence.length, ambiguousBaseCount }
}

export function reverseComplement(sequence: string): string {
  const complement: Record<string, string> = {
    A: 'T', C: 'G', G: 'C', T: 'A',
    R: 'Y', Y: 'R', S: 'S', W: 'W', K: 'M', M: 'K',
    B: 'V', V: 'B', D: 'H', H: 'D', N: 'N',
  }
  const upper = sequence.toUpperCase()
  const reversed = Buffer.allocUnsafe(upper.length)

  for (let index = 0; index < upper.length; index += 1) {
    const base = upper[upper.length - index - 1]
    const mapped = complement[base]
    reversed[index] = (mapped ?? base).charCodeAt(0)
  }

  return reversed.toString('ascii')
}

function validateProfile(profile: ScreeningProfile) {
  if (
    !Number.isInteger(profile.windowLength)
    || profile.windowLength < 1
    || profile.windowLength > 256
    || !Number.isInteger(profile.reviewThreshold)
    || profile.reviewThreshold < 0
    || profile.reviewThreshold > 100
    || !Number.isInteger(profile.blockThreshold)
    || profile.blockThreshold < profile.reviewThreshold
    || profile.blockThreshold > 100
    || !profile.policyVersion.trim()
    || !profile.jurisdiction.trim()
  ) {
    throw new Error('Invalid local screening profile')
  }
}

export function createScreeningIndex(
  sources: ScreeningReferenceSource[],
  profile: ScreeningProfile,
  engineReference: string,
): ScreeningIndex {
  validateProfile(profile)

  const postings = new Map<string, ScreeningPosting[]>()
  const references: IndexedReference[] = []

  for (const source of sources) {
    for (const record of source.records) {
      const sequence = record.sequence.toUpperCase().replaceAll('U', 'T')
      if (!sequence || !iupacBases.test(sequence) || sequence.length < profile.windowLength) {
        throw new Error('Invalid local reference record')
      }

      const recordIndex = references.length
      references.push({
        referenceId: record.id ?? `${source.kind}:${recordIndex}`,
        sourceKind: source.kind,
        disposition: record.disposition,
        windowCount: sequence.length - profile.windowLength + 1,
        sequence,
      })
      const strands: Array<'forward' | 'reverse'> = ['forward', 'reverse']
      const strandsSequences = [sequence, reverseComplement(sequence)]

      for (let strandIndex = 0; strandIndex < strands.length; strandIndex += 1) {
        const strand = strands[strandIndex]
        const strandSequence = strandsSequences[strandIndex]
        const uniqueKmers = new Set<string>()

        for (let offset = 0; offset <= strandSequence.length - profile.windowLength; offset += 1) {
          const kmer = strandSequence.slice(offset, offset + profile.windowLength)
          if (isCanonicalKmer(kmer)) uniqueKmers.add(kmer)
        }

        for (const kmer of uniqueKmers) {
          let postingsForKmer = postings.get(kmer)
          if (!postingsForKmer) {
            if (postings.size >= maxIndexedKmers) throw new Error('Local reference index exceeds its configured limit')
            postingsForKmer = []
            postings.set(kmer, postingsForKmer)
          }
          postingsForKmer.push({ referenceIndex: recordIndex, strand })
        }
      }
    }
  }

  if (references.length === 0 || postings.size === 0) {
    throw new Error('Local screening reference index is empty')
  }

  return { profile, engineReference, postings, references }
}

const canonicalBases = ['A', 'C', 'G', 'T']

function kmerVariants(kmer: string, tolerance: number): string[] {
  if (tolerance <= 0) return [kmer]

  const variants = new Set<string>([kmer])

  if (tolerance >= 1) {
    for (let i = 0; i < kmer.length; i += 1) {
      for (const base of canonicalBases) {
        if (base === kmer[i]) continue
        variants.add(kmer.slice(0, i) + base + kmer.slice(i + 1))
      }
    }
  }

  if (tolerance >= 2) {
    for (let i = 0; i < kmer.length; i += 1) {
      for (let j = i + 1; j < kmer.length; j += 1) {
        for (const baseI of canonicalBases) {
          if (baseI === kmer[i]) continue
          for (const baseJ of canonicalBases) {
            if (baseJ === kmer[j]) continue
            variants.add(
              kmer.slice(0, i) + baseI + kmer.slice(i + 1, j) + baseJ + kmer.slice(j + 1),
            )
          }
        }
      }
    }
  }

  return [...variants]
}

export function evaluateSequence(
  sequence: string,
  index: ScreeningIndex,
  settings: { reviewThreshold: number; automaticBlock: boolean; mutationTolerance?: number; alignment?: AlignmentEngine },
): ScreeningResult {
  const { windowLength, blockThreshold } = index.profile
  const reviewThreshold = Math.min(index.profile.reviewThreshold, Math.max(0, Math.min(100, settings.reviewThreshold)))
  const totalWindows = sequence.length - windowLength + 1
  const ambiguousBaseCount = countAmbiguousBases(sequence)

  if (sequence.length === 0 || totalWindows <= 0) {
    return {
      decision: 'FLAGGED_FOR_REVIEW',
      reasonCode: 'SEQUENCE_TOO_SHORT',
      score: 0,
      matchedSourceKinds: [],
      matches: [],
    }
  }

  const rawMutationTolerance = settings.mutationTolerance ?? 0
  const mutationTolerance = Number.isFinite(rawMutationTolerance)
    ? Math.max(0, Math.min(2, Math.trunc(rawMutationTolerance)))
    : 0
  const matchedWindowsByReference = new Map<number, number[]>()
  const approximateByReference = new Set<number>()
  const strandsByReference = new Map<number, Set<'forward' | 'reverse'>>()

  for (let offset = 0; offset < totalWindows; offset += 1) {
    const kmer = sequence.slice(offset, offset + windowLength)
    if (!isCanonicalKmer(kmer)) continue

    const variants = kmerVariants(kmer, mutationTolerance)
    const matchedThisWindow = new Set<number>()

    for (const variant of variants) {
      for (const posting of index.postings.get(variant) ?? []) {
        const referenceIndex = posting.referenceIndex
        if (matchedThisWindow.has(referenceIndex)) continue
        matchedThisWindow.add(referenceIndex)

        const offsets = matchedWindowsByReference.get(referenceIndex)
        if (offsets) {
          offsets.push(offset)
        } else {
          matchedWindowsByReference.set(referenceIndex, [offset])
        }

        const strands = strandsByReference.get(referenceIndex) ?? new Set<'forward' | 'reverse'>()
        strands.add(posting.strand)
        strandsByReference.set(referenceIndex, strands)

        if (variant !== kmer) {
          approximateByReference.add(referenceIndex)
        }
      }
    }
  }

  let bestScore = 0
  let hasReviewMatch = false
  let hasBlockingMatch = false
  const matchedSourceKinds = new Set<ScreeningSourceKind>()
  const matches: ScreeningMatch[] = []

  for (const [referenceIndex, offsets] of matchedWindowsByReference) {
    const reference = index.references[referenceIndex]
    const matchedWindows = offsets.length
    const queryCoverage = matchedWindows / totalWindows
    const referenceCoverage = Math.min(1, matchedWindows / reference.windowCount)
    const score = Math.min(100, Math.max(queryCoverage, referenceCoverage) * 100)
    bestScore = Math.max(bestScore, score)

    matches.push({
      referenceId: reference.referenceId,
      sourceKind: reference.sourceKind,
      disposition: reference.disposition,
      score,
      matchedWindows,
      queryCoverage,
      referenceCoverage,
      queryOffsets: [...new Set(offsets)].sort((left, right) => left - right),
      strands: [...(strandsByReference.get(referenceIndex) ?? new Set())].sort(),
      approximate: approximateByReference.has(referenceIndex),
    })

    if (reference.disposition === 'block' && score >= blockThreshold) {
      hasBlockingMatch = true
      matchedSourceKinds.add(reference.sourceKind)
    }

    if (score >= reviewThreshold) {
      matchedSourceKinds.add(reference.sourceKind)
      hasReviewMatch = true
    }
  }

  matches.sort((left, right) => right.score - left.score)

  if (settings.alignment && matches.length > 0) {
    for (const match of matches) {
      const reference = index.references.find((item) => item.referenceId === match.referenceId)
      if (!reference) continue

      const alignment = settings.alignment.align(sequence, reference.sequence)
      match.alignmentScore = alignment.score

      if (alignment.identity >= 0.5) {
        matchedSourceKinds.add(match.sourceKind)
        hasReviewMatch = true
        if (match.score < reviewThreshold) {
          match.score = Math.max(match.score, Math.round(alignment.identity * 100))
        }
        bestScore = Math.max(bestScore, match.score)
      }
    }

    matches.sort((left, right) => right.score - left.score)
  }

  if (hasBlockingMatch && settings.automaticBlock) {
    return {
      decision: 'REJECTED',
      reasonCode: 'RESTRICTED_MATCH_BLOCKED',
      score: bestScore,
      matchedSourceKinds: [...matchedSourceKinds].sort(),
      matches,
    }
  }

  if (hasBlockingMatch) {
    return {
      decision: 'FLAGGED_FOR_REVIEW',
      reasonCode: 'RESTRICTED_MATCH_REQUIRES_REVIEW',
      score: bestScore,
      matchedSourceKinds: [...matchedSourceKinds].sort(),
      matches,
    }
  }

  if (ambiguousBaseCount > 0) {
    return {
      decision: 'FLAGGED_FOR_REVIEW',
      reasonCode: 'AMBIGUOUS_BASES',
      score: bestScore,
      matchedSourceKinds: [...matchedSourceKinds].sort(),
      matches,
    }
  }

  if (hasReviewMatch) {
    return {
      decision: 'FLAGGED_FOR_REVIEW',
      reasonCode: 'MATCH_REQUIRES_REVIEW',
      score: bestScore,
      matchedSourceKinds: [...matchedSourceKinds].sort(),
      matches,
    }
  }

  return {
    decision: 'APPROVED',
    reasonCode: 'NO_REFERENCE_MATCH',
    score: bestScore,
    matchedSourceKinds: [...matchedSourceKinds].sort(),
    matches,
  }
}

export function reasonForScreeningResult(result: ScreeningResult): string {
  const reasons: Record<ScreeningReasonCode, string> = {
    NO_REFERENCE_MATCH: 'Aucune correspondance selon les corpus locaux actifs.',
    MATCH_REQUIRES_REVIEW: 'Une correspondance requiert une revue humaine.',
    RESTRICTED_MATCH_REQUIRES_REVIEW: 'Une correspondance à haut risque requiert une décision de conformité.',
    RESTRICTED_MATCH_BLOCKED: 'La commande a été bloquée selon la politique de screening active.',
    AMBIGUOUS_BASES: 'Des bases ambiguës empêchent une validation automatique.',
    SEQUENCE_TOO_SHORT: 'La séquence est trop courte pour la fenêtre de référence active.',
  }

  return reasons[result.reasonCode]
}

export function roundScreeningScore(score: number): number {
  return Math.round(score * 1000) / 1000
}
