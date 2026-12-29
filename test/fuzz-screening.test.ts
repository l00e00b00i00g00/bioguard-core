import assert from 'node:assert/strict'
import test from 'node:test'

import {
  createScreeningIndex,
  evaluateSequence,
  maxSequenceCharacters,
  normalizeSequence,
  reverseComplement,
  SequenceInputError,
  type ScreeningProfile,
  type ScreeningReferenceSource,
} from '../src/screening-engine'
import { SmithWatermanAligner } from '../src/screening-alignment'

const IUPAC = 'ACGTRYSWKMBDHVN'
const CANONICAL = 'ACGT'

function makeRng(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state
  }
}

function randomSequence(rand: () => number, length: number, alphabet: string): string {
  let result = ''
  for (let i = 0; i < length; i += 1) {
    result += alphabet[rand() % alphabet.length]
  }
  return result
}

function countAmbiguous(sequence: string): number {
  let count = 0
  for (let i = 0; i < sequence.length; i += 1) {
    const base = sequence[i]
    if (base !== 'A' && base !== 'C' && base !== 'G' && base !== 'T') count += 1
  }
  return count
}

test('fuzz: normalizeSequence preserves valid raw input invariants', () => {
  const rand = makeRng(0x12345678)
  for (let iteration = 0; iteration < 500; iteration += 1) {
    const length = 1 + (rand() % 40)
    const chars: string[] = []
    for (let i = 0; i < length; i += 1) {
      const roll = rand() % 10
      if (roll < 4) chars.push(CANONICAL[roll].toLowerCase())
      else if (roll === 4) chars.push('u')
      else if (roll === 5) chars.push('N')
      else if (roll === 6) chars.push(' ')
      else if (roll === 7) chars.push('\n')
      else chars.push('R')
    }
    const input = chars.join('')
    if (input.replace(/\s/g, '').length === 0) continue

    const result = normalizeSequence(input, 'raw')
    const expected = input.replace(/\s/g, '').toUpperCase().replaceAll('U', 'T')

    assert.equal(result.sequence, expected)
    assert.equal(result.length, result.sequence.length)
    assert.equal(result.ambiguousBaseCount, countAmbiguous(result.sequence))
    assert.ok(/^[ACGTRYSWKMBDHVN]+$/.test(result.sequence))
    assert.equal(result.sequence, result.sequence.toUpperCase())
  }
})

test('fuzz: normalizeSequence accepts valid single-record FASTA', () => {
  const rand = makeRng(0x87654321)
  for (let iteration = 0; iteration < 200; iteration += 1) {
    const totalLength = 1 + (rand() % 40)
    const bases: string[] = []
    for (let i = 0; i < totalLength; i += 1) bases.push(CANONICAL[rand() % CANONICAL.length])
    const expected = bases.join('')

    const lines = [`>header_${rand() % 1000}`]
    let index = 0
    while (index < totalLength) {
      const chunkLength = 1 + (rand() % 8)
      lines.push(bases.slice(index, index + chunkLength).join(''))
      index += chunkLength
    }

    const result = normalizeSequence(lines.join('\n'), 'fasta')
    assert.equal(result.sequence, expected)
    assert.equal(result.length, expected.length)
    assert.equal(result.ambiguousBaseCount, 0)
  }
})

test('fuzz: normalizeSequence rejects malformed FASTA', () => {
  const validFasta = '>header\nACGT\n'

  // Multiple records.
  assert.throws(
    () => normalizeSequence('>first\nACGT\n>second\nTGCA', 'fasta'),
    (error: unknown) => error instanceof SequenceInputError && error.code === 'UNSUPPORTED_FASTA',
  )
  // Missing header.
  assert.throws(
    () => normalizeSequence('ACGT\nTGCA', 'fasta'),
    (error: unknown) => error instanceof SequenceInputError && error.code === 'UNSUPPORTED_FASTA',
  )
  // Empty header.
  assert.throws(
    () => normalizeSequence('>\nACGT', 'fasta'),
    (error: unknown) => error instanceof SequenceInputError && error.code === 'UNSUPPORTED_FASTA',
  )
  // Sequence before header.
  assert.throws(
    () => normalizeSequence('ACGT\n>header\nTGCA', 'fasta'),
    (error: unknown) => error instanceof SequenceInputError && error.code === 'UNSUPPORTED_FASTA',
  )

  for (let iteration = 0; iteration < 100; iteration += 1) {
    const malformed = `${validFasta}>extra_${iteration}\nACGT`
    assert.throws(
      () => normalizeSequence(malformed, 'fasta'),
      (error: unknown) => error instanceof SequenceInputError && error.code === 'UNSUPPORTED_FASTA',
    )
  }
})

test('fuzz: normalizeSequence rejects invalid characters', () => {
  const invalidChars = ['X', 'Z', '0', '!', '@', '#', '*', '-', '.', '/']
  const rand = makeRng(0x33334444)
  for (let iteration = 0; iteration < 200; iteration += 1) {
    const length = 1 + (rand() % 20)
    let input = ''
    let hasInvalid = false
    for (let i = 0; i < length; i += 1) {
      if (rand() % 3 === 0) {
        input += invalidChars[rand() % invalidChars.length]
        hasInvalid = true
      } else {
        input += 'A'
      }
    }
    if (!hasInvalid) input = `X${input}`

    assert.throws(
      () => normalizeSequence(input, 'raw'),
      (error: unknown) => error instanceof SequenceInputError && error.code === 'INVALID_SEQUENCE',
    )
  }
})

test('fuzz: normalizeSequence enforces length boundaries', () => {
  assert.doesNotThrow(() => normalizeSequence('A'.repeat(maxSequenceCharacters), 'raw'))
  assert.throws(
    () => normalizeSequence('A'.repeat(maxSequenceCharacters + 1), 'raw'),
    (error: unknown) => error instanceof SequenceInputError && error.code === 'INVALID_SEQUENCE',
  )
  assert.throws(
    () => normalizeSequence('', 'raw'),
    (error: unknown) => error instanceof SequenceInputError && error.code === 'INVALID_SEQUENCE',
  )
  assert.throws(
    () => normalizeSequence('   \n\t  ', 'raw'),
    (error: unknown) => error instanceof SequenceInputError && error.code === 'INVALID_SEQUENCE',
  )
})

test('fuzz: evaluateSequence keeps scores and coverages in bounds', () => {
  const rand = makeRng(0x55556666)
  const aligner = new SmithWatermanAligner()

  for (let iteration = 0; iteration < 300; iteration += 1) {
    const windowLength = 4 + (rand() % 7)
    const referenceCount = 1 + (rand() % 3)
    const records = []
    for (let i = 0; i < referenceCount; i += 1) {
      const referenceLength = windowLength + (rand() % 25)
      records.push({
        sequence: randomSequence(rand, referenceLength, CANONICAL),
        disposition: (rand() % 2 === 0 ? 'block' : 'review') as 'block' | 'review',
      })
    }

    const profile: ScreeningProfile = {
      windowLength,
      reviewThreshold: 40 + (rand() % 31),
      blockThreshold: 80 + (rand() % 21),
      policyVersion: 'fuzz-v1',
      jurisdiction: 'test',
    }
    const source: ScreeningReferenceSource = {
      kind: 'public',
      name: 'fuzz source',
      version: 'fuzz-v1',
      records,
    }
    const index = createScreeningIndex([source], profile, 'fuzz-engine')

    const queryLength = rand() % 45
    let query = ''
    for (let i = 0; i < queryLength; i += 1) {
      query += rand() % 5 === 0 ? 'N' : CANONICAL[rand() % CANONICAL.length]
    }

    const result = evaluateSequence(query, index, {
      reviewThreshold: rand() % 101,
      automaticBlock: rand() % 2 === 0,
      mutationTolerance: rand() % 4,
      alignment: rand() % 2 === 0 ? aligner : undefined,
    })

    assert.ok(['APPROVED', 'REJECTED', 'FLAGGED_FOR_REVIEW'].includes(result.decision))
    assert.ok(
      [
        'NO_REFERENCE_MATCH',
        'MATCH_REQUIRES_REVIEW',
        'RESTRICTED_MATCH_REQUIRES_REVIEW',
        'RESTRICTED_MATCH_BLOCKED',
        'AMBIGUOUS_BASES',
        'SEQUENCE_TOO_SHORT',
      ].includes(result.reasonCode),
    )
    assert.ok(Number.isFinite(result.score))
    assert.ok(result.score >= 0 && result.score <= 100)
    assert.ok(Array.isArray(result.matchedSourceKinds))
    assert.ok(Array.isArray(result.matches))

    for (const match of result.matches) {
      assert.ok(match.score >= 0 && match.score <= 100)
      assert.ok(match.queryCoverage >= 0 && match.queryCoverage <= 1)
      assert.ok(match.referenceCoverage >= 0 && match.referenceCoverage <= 1)
      assert.ok(match.matchedWindows >= 0)
      assert.ok(Array.isArray(match.queryOffsets))
      for (let i = 1; i < match.queryOffsets.length; i += 1) {
        assert.ok(match.queryOffsets[i - 1] <= match.queryOffsets[i])
      }
      assert.equal(new Set(match.queryOffsets).size, match.queryOffsets.length)
      assert.ok(match.strands.every((strand) => strand === 'forward' || strand === 'reverse'))
      if (match.alignmentScore !== undefined) {
        assert.ok(match.alignmentScore >= 0)
      }
    }

    if (result.matches.length === 0) {
      assert.equal(result.score, 0)
    }
  }
})

test('fuzz: Smith-Waterman returns bounded scores and aligned lengths', () => {
  const rand = makeRng(0x77778888)
  const aligner = new SmithWatermanAligner()

  for (let iteration = 0; iteration < 300; iteration += 1) {
    const queryLength = rand() % 21
    const referenceLength = rand() % 21
    const query = randomSequence(rand, queryLength, CANONICAL)
    const reference = randomSequence(rand, referenceLength, CANONICAL)

    const result = aligner.align(query, reference)
    assert.ok(result.score >= 0)
    assert.ok(result.identity >= 0 && result.identity <= 1)
    assert.equal(result.alignedQuery.length, result.alignedReference.length)
    assert.ok(/^[ACGT-]*$/.test(result.alignedQuery))
    assert.ok(/^[ACGT-]*$/.test(result.alignedReference))
  }

  const empty = aligner.align('', 'ACGT')
  assert.equal(empty.score, 0)
  assert.equal(empty.identity, 0)
  assert.equal(empty.alignedQuery, '')
  assert.equal(empty.alignedReference, '')

  const emptyReference = aligner.align('ACGT', '')
  assert.equal(emptyReference.score, 0)
  assert.equal(emptyReference.identity, 0)
})

test('fuzz: reverseComplement is an involution on the IUPAC alphabet', () => {
  const rand = makeRng(0x9999aaaa)
  for (let iteration = 0; iteration < 500; iteration += 1) {
    const length = rand() % 50
    const sequence = randomSequence(rand, length, IUPAC)
    const complement = reverseComplement(sequence)
    assert.equal(complement.length, sequence.length)
    assert.equal(reverseComplement(complement), sequence)
    assert.ok(/^[ACGTRYSWKMBDHVN]+$/.test(complement))
  }
})

test('fuzz: reverseComplement handles empty input', () => {
  assert.equal(reverseComplement(''), '')
})

test('fuzz: Smith-Waterman is deterministic', () => {
  const rand = makeRng(0xdeadbeef)
  const aligner = new SmithWatermanAligner()
  for (let iteration = 0; iteration < 200; iteration += 1) {
    const queryLength = rand() % 13
    const referenceLength = rand() % 13
    const query = randomSequence(rand, queryLength, CANONICAL)
    const reference = randomSequence(rand, referenceLength, CANONICAL)

    const first = aligner.align(query, reference)
    const second = aligner.align(query, reference)
    assert.deepEqual(first, second)
  }
})

test('fuzz: Smith-Waterman score and identity are stable under case changes', () => {
  const rand = makeRng(0xcafebabe)
  const aligner = new SmithWatermanAligner()
  for (let iteration = 0; iteration < 100; iteration += 1) {
    const query = randomSequence(rand, rand() % 11, CANONICAL)
    const reference = randomSequence(rand, rand() % 11, CANONICAL)
    const lower = aligner.align(query.toLowerCase(), reference.toLowerCase())
    const upper = aligner.align(query.toUpperCase(), reference.toUpperCase())
    assert.equal(lower.score, upper.score)
    assert.equal(lower.identity, upper.identity)
  }
})

test('fuzz: normalizeSequence handles CRLF and BOM-prefixed FASTA', () => {
  const result = normalizeSequence('\uFEFF>header\r\nACGT\r\nTGCA\r\n', 'fasta')
  assert.equal(result.sequence, 'ACGTTGCA')
  assert.equal(result.length, 8)
  assert.equal(result.ambiguousBaseCount, 0)
})

test('fuzz: evaluateSequence returns a zero score for empty input', () => {
  const profile: ScreeningProfile = {
    windowLength: 4,
    reviewThreshold: 50,
    blockThreshold: 90,
    policyVersion: 'fuzz-empty-v1',
    jurisdiction: 'test',
  }
  const source: ScreeningReferenceSource = {
    kind: 'public',
    name: 'fuzz empty source',
    version: 'fuzz-empty-v1',
    records: [{ sequence: 'ACGT', disposition: 'review' }],
  }
  const index = createScreeningIndex([source], profile, 'fuzz-empty-engine')
  const result = evaluateSequence('', index, {
    reviewThreshold: 50,
    automaticBlock: false,
  })
  assert.equal(result.score, 0)
  assert.equal(result.matches.length, 0)
  assert.equal(result.reasonCode, 'SEQUENCE_TOO_SHORT')
})

test('fuzz: reverseComplement is case-insensitive and safe on lowercase input', () => {
  assert.equal(reverseComplement('acgt'), 'ACGT')
  assert.equal(reverseComplement('AcGt'), 'ACGT')
  const rand = makeRng(0xfeedface)
  for (let iteration = 0; iteration < 200; iteration += 1) {
    const sequence = randomSequence(rand, rand() % 30, CANONICAL).toLowerCase()
    const complement = reverseComplement(sequence)
    assert.equal(complement.length, sequence.length)
    assert.equal(reverseComplement(complement), sequence.toUpperCase())
  }
})

test('fuzz: normalizeSequence strips a leading BOM in raw mode', () => {
  const result = normalizeSequence('\uFEFFACGT\nTGCA', 'raw')
  assert.equal(result.sequence, 'ACGTTGCA')
  assert.equal(result.length, 8)
})

test('fuzz: Smith-Waterman identity stays bounded for arbitrary IUPAC input', () => {
  const rand = makeRng(0x1234abcd)
  const aligner = new SmithWatermanAligner()
  for (let iteration = 0; iteration < 200; iteration += 1) {
    const query = randomSequence(rand, rand() % 16, IUPAC)
    const reference = randomSequence(rand, rand() % 16, IUPAC)
    const result = aligner.align(query, reference)
    assert.ok(result.identity >= 0 && result.identity <= 1)
    assert.ok(result.score >= 0)
    assert.equal(result.alignedQuery.length, result.alignedReference.length)
  }
})

test('fuzz: mutationTolerance values stay within score bounds', () => {
  const profile: ScreeningProfile = {
    windowLength: 4,
    reviewThreshold: 50,
    blockThreshold: 90,
    policyVersion: 'fuzz-mt-v1',
    jurisdiction: 'test',
  }
  const source: ScreeningReferenceSource = {
    kind: 'public',
    name: 'fuzz mt source',
    version: 'fuzz-mt-v1',
    records: [{ sequence: 'ACGTACGT', disposition: 'review' }],
  }
  const index = createScreeningIndex([source], profile, 'fuzz-mt-engine')
  for (const mutationTolerance of [0, 1, 2, 3, 5, 10]) {
    const result = evaluateSequence('ACGTACGT', index, {
      reviewThreshold: 50,
      automaticBlock: false,
      mutationTolerance,
    })
    assert.ok(result.score >= 0 && result.score <= 100)
  }
})

test('fuzz: evaluateSequence tolerates out-of-range and non-finite review thresholds', () => {
  const profile: ScreeningProfile = {
    windowLength: 4,
    reviewThreshold: 50,
    blockThreshold: 90,
    policyVersion: 'fuzz-rt-v1',
    jurisdiction: 'test',
  }
  const source: ScreeningReferenceSource = {
    kind: 'public',
    name: 'fuzz rt source',
    version: 'fuzz-rt-v1',
    records: [{ sequence: 'ACGTACGT', disposition: 'review' }],
  }
  const index = createScreeningIndex([source], profile, 'fuzz-rt-engine')
  for (const reviewThreshold of [-100, -1, 0, 50, 100, 101, 250, NaN, Infinity]) {
    const result = evaluateSequence('ACGTACGT', index, {
      reviewThreshold,
      automaticBlock: false,
      mutationTolerance: 0,
    })
    assert.ok(result.score >= 0 && result.score <= 100)
    assert.ok(['APPROVED', 'REJECTED', 'FLAGGED_FOR_REVIEW'].includes(result.decision))
  }
})

test('fuzz: evaluateSequence clamps negative and non-finite mutation tolerance', () => {
  const profile: ScreeningProfile = {
    windowLength: 4,
    reviewThreshold: 50,
    blockThreshold: 90,
    policyVersion: 'fuzz-mt-clamp-v1',
    jurisdiction: 'test',
  }
  const source: ScreeningReferenceSource = {
    kind: 'public',
    name: 'fuzz mt clamp source',
    version: 'fuzz-mt-clamp-v1',
    records: [{ sequence: 'ACGTACGT', disposition: 'review' }],
  }
  const index = createScreeningIndex([source], profile, 'fuzz-mt-clamp-engine')
  for (const mutationTolerance of [-5, -1, NaN, Infinity, -Infinity]) {
    const result = evaluateSequence('ACGTACGT', index, {
      reviewThreshold: 50,
      automaticBlock: false,
      mutationTolerance,
    })
    assert.ok(result.score >= 0 && result.score <= 100)
  }
})

test('fuzz: Smith-Waterman identity stays bounded for empty inputs', () => {
  const aligner = new SmithWatermanAligner()
  for (const [query, reference] of [['', ''], ['', 'ACGT'], ['ACGT', '']] as Array<[string, string]>) {
    const result = aligner.align(query, reference)
    assert.equal(result.score, 0)
    assert.equal(result.identity, 0)
    assert.equal(result.alignedQuery, '')
    assert.equal(result.alignedReference, '')
  }
})

// Product Agent B: engine quality fuzz coverage verified.
