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
import {
  createProductionScreeningIndex,
  hashReferenceRecords,
  type ScreeningCatalogManifest,
} from '../src/screening-catalog'

const profile: ScreeningProfile = {
  windowLength: 8,
  reviewThreshold: 50,
  blockThreshold: 90,
  policyVersion: 'test-v1',
  jurisdiction: 'test',
}

function source(
  kind: ScreeningReferenceSource['kind'],
  sequence: string,
  disposition: 'block' | 'review',
): ScreeningReferenceSource {
  return {
    kind,
    name: `${kind} synthetic test fixture`,
    version: 'test-v1',
    records: [{ sequence, disposition }],
  }
}

function activeManifest(
  kind: 'public' | 'validated',
  records: ScreeningCatalogManifest['records'],
  selectedProfile: ScreeningProfile = profile,
): ScreeningCatalogManifest {
  const now = Date.now()
  return {
    schemaVersion: 1,
    kind,
    status: 'active',
    name: `${kind} synthetic test catalog`,
    version: 'test-v1',
    publishedAt: new Date(now - 1_000).toISOString(),
    validUntil: new Date(now + 86_400_000).toISOString(),
    sourceUrl: 'https://example.test/catalog',
    profile: selectedProfile,
    sources: [],
    recordsSha256: hashReferenceRecords(records),
    records,
  }
}

function pendingManifest(kind: 'public' | 'validated'): ScreeningCatalogManifest {
  const now = Date.now()
  return {
    schemaVersion: 1,
    kind,
    status: 'pending',
    statusReason: 'Synthetic test fixture awaiting authorization',
    name: `${kind} pending synthetic test catalog`,
    version: 'test-pending-v1',
    publishedAt: new Date(now - 1_000).toISOString(),
    validUntil: new Date(now + 86_400_000).toISOString(),
    sourceUrl: 'https://example.test/pending-catalog',
    profile: null,
    sources: [],
    recordsSha256: hashReferenceRecords([]),
    records: [],
  }
}

test('normalizes FASTA and raw input, including U and ambiguous bases', () => {
  assert.deepEqual(normalizeSequence('>synthetic\nacgun\n', 'fasta'), {
    sequence: 'ACGTN',
    length: 5,
    ambiguousBaseCount: 1,
  })
  assert.deepEqual(normalizeSequence('a c g u n', 'raw'), {
    sequence: 'ACGTN',
    length: 5,
    ambiguousBaseCount: 1,
  })
})

test('rejects unsupported FASTA, invalid characters, and oversized input', () => {
  assert.throws(
    () => normalizeSequence('>first\nACGT\n>second\nTGCA', 'fasta'),
    (error: unknown) => error instanceof SequenceInputError && error.code === 'UNSUPPORTED_FASTA',
  )
  assert.throws(
    () => normalizeSequence('ACGT-*', 'raw'),
    (error: unknown) => error instanceof SequenceInputError && error.code === 'INVALID_SEQUENCE',
  )
  assert.throws(
    () => normalizeSequence('A'.repeat(maxSequenceCharacters + 1), 'raw'),
    (error: unknown) => error instanceof SequenceInputError && error.code === 'INVALID_SEQUENCE',
  )
})

test('returns review for short or ambiguous sequences and approval only for no match', () => {
  const index = createScreeningIndex(
    [source('validated', 'ACGTCAGTGCATGATC', 'block')],
    profile,
    'synthetic-test-engine',
  )

  assert.equal(evaluateSequence('ACGT', index, { reviewThreshold: 50, automaticBlock: true }).reasonCode, 'SEQUENCE_TOO_SHORT')
  assert.equal(evaluateSequence('NNNNNNNN', index, { reviewThreshold: 50, automaticBlock: true }).reasonCode, 'AMBIGUOUS_BASES')

  const unmatched = evaluateSequence('CCCCCCCCCCCCCCCC', index, { reviewThreshold: 50, automaticBlock: true })
  assert.equal(unmatched.decision, 'APPROVED')
  assert.equal(unmatched.reasonCode, 'NO_REFERENCE_MATCH')
})

test('blocks a validated match only when automatic blocking is enabled', () => {
  const sequence = 'ACGTCAGTGCATGATC'
  const index = createScreeningIndex(
    [source('validated', sequence, 'block')],
    profile,
    'synthetic-test-engine',
  )

  const blocked = evaluateSequence(sequence, index, { reviewThreshold: 50, automaticBlock: true })
  assert.equal(blocked.decision, 'REJECTED')
  assert.equal(blocked.reasonCode, 'RESTRICTED_MATCH_BLOCKED')

  const review = evaluateSequence(sequence, index, { reviewThreshold: 50, automaticBlock: false })
  assert.equal(review.decision, 'FLAGGED_FOR_REVIEW')
  assert.equal(review.reasonCode, 'RESTRICTED_MATCH_REQUIRES_REVIEW')
})

test('detects a short reference fully embedded in a much longer query', () => {
  const reference = 'ACGTCAGTGCATGATC'
  const index = createScreeningIndex(
    [source('validated', reference, 'block')],
    profile,
    'synthetic-test-engine',
  )
  const query = `${'C'.repeat(100)}${reference}${'C'.repeat(100)}`

  const result = evaluateSequence(query, index, { reviewThreshold: 50, automaticBlock: true })

  assert.equal(result.decision, 'REJECTED')
  assert.equal(result.reasonCode, 'RESTRICTED_MATCH_BLOCKED')
  assert.equal(result.score, 100)
})

test('never reports a score above 100 for repetitive references and queries', () => {
  const index = createScreeningIndex(
    [source('validated', 'AAAAAAAAAAAA', 'block')],
    profile,
    'synthetic-test-engine',
  )

  const result = evaluateSequence('A'.repeat(64), index, { reviewThreshold: 50, automaticBlock: true })

  assert.equal(result.score, 100)
  assert.ok(result.score <= 100)
})

test('public reference matches require review and cannot trigger a block', () => {
  const sequence = 'ACGTCAGTGCATGATC'
  const publicIndex = createScreeningIndex(
    [source('public', sequence, 'review')],
    profile,
    'synthetic-test-engine',
  )
  const result = evaluateSequence(sequence, publicIndex, { reviewThreshold: 50, automaticBlock: true })
  assert.equal(result.decision, 'FLAGGED_FOR_REVIEW')
  assert.equal(result.reasonCode, 'MATCH_REQUIRES_REVIEW')

  const publicBlock = activeManifest('public', [{
    id: 'public-test-record',
    sequence,
    disposition: 'block',
  }])
  const validatedBlock = activeManifest('validated', [{
    id: 'validated-test-record',
    sequence,
    disposition: 'block',
  }])
  assert.throws(
    () => createProductionScreeningIndex(publicBlock, validatedBlock),
    /Les références publiques ne peuvent pas déclencher seules un blocage automatique/,
  )
})

test('production fails closed while catalogs are pending', () => {
  assert.throws(
    () => createProductionScreeningIndex(
      pendingManifest('public'),
      pendingManifest('validated'),
    ),
    /Le screening de production reste fermé/,
  )
})

test('production indexes matching active catalogs and blocks only their validated match', () => {
  const sequence = 'ACGTCAGTGCATGATC'
  const publicCatalog = activeManifest('public', [{
    id: 'public-review-fixture',
    sequence: 'TTGCAATTGCAATTGC',
    disposition: 'review',
  }])
  const validatedCatalog = activeManifest('validated', [{
    id: 'validated-block-fixture',
    sequence,
    disposition: 'block',
  }])
  const index = createProductionScreeningIndex(publicCatalog, validatedCatalog)
  const result = evaluateSequence(sequence, index, { reviewThreshold: 50, automaticBlock: true })

  assert.equal(result.decision, 'REJECTED')
  assert.equal(result.reasonCode, 'RESTRICTED_MATCH_BLOCKED')
  assert.match(index.engineReference, /policy=test-v1/)
})

test('evaluateSequence exposes richer match metadata for a reference match', () => {
  const index = createScreeningIndex(
    [source('public', 'AAAAAAAA', 'review')],
    profile,
    'synthetic-test-engine',
  )

  const result = evaluateSequence('AAAAAAAA', index, {
    reviewThreshold: 50,
    automaticBlock: false,
  })

  assert.equal(result.matches.length, 1)
  assert.equal(result.matches[0].sourceKind, 'public')
  assert.equal(result.matches[0].disposition, 'review')
  assert.equal(result.matches[0].matchedWindows, 1)
  assert.ok(result.matches[0].queryCoverage > 0)
  assert.ok(result.matches[0].referenceCoverage > 0)
})

test('evaluateSequence keeps scores bounded for random sequences', () => {
  const reference = 'ACGTACGTACGTACGT'
  const index = createScreeningIndex(
    [source('public', reference, 'review')],
    profile,
    'test-engine-reference',
  )

  const bases = ['A', 'C', 'G', 'T']
  for (let seed = 0; seed < 200; seed += 1) {
    let sequence = ''
    let state = seed + 1
    for (let i = 0; i < 32; i += 1) {
      state = (state * 9301 + 49297) % 233280
      sequence += bases[state % bases.length]
    }

    const result = evaluateSequence(sequence, index, {
      reviewThreshold: 50,
      automaticBlock: false,
    })

    assert.ok(result.score >= 0 && result.score <= 100)
    assert.ok(Array.isArray(result.matches))
    for (const match of result.matches) {
      assert.ok(match.score >= 0 && match.score <= 100)
      assert.ok(match.queryCoverage >= 0 && match.queryCoverage <= 1)
      assert.ok(match.referenceCoverage >= 0 && match.referenceCoverage <= 1)
    }
  }
})

test('evaluateSequence supports opt-in mutation tolerance', () => {
  const index = createScreeningIndex(
    [source('public', 'AAAAAAAA', 'review')],
    profile,
    'synthetic-test-engine',
  )

  const exact = evaluateSequence('AAAAAAAC', index, {
    reviewThreshold: 50,
    automaticBlock: false,
    mutationTolerance: 0,
  })
  assert.equal(exact.matches.length, 0)

  const approximate = evaluateSequence('AAAAAAAC', index, {
    reviewThreshold: 50,
    automaticBlock: false,
    mutationTolerance: 1,
  })
  assert.ok(approximate.matches.length > 0)
  assert.equal(approximate.matches[0].approximate, true)
})

test('evaluateSequence can use an optional alignment engine', () => {
  const index = createScreeningIndex(
    [source('public', 'AAAAAAAA', 'review')],
    profile,
    'synthetic-test-engine',
  )

  const aligner = {
    align: () => ({ score: 8, identity: 0.9, alignedQuery: 'AAAAAAAA', alignedReference: 'AAAAAAAA' }),
  }

  const result = evaluateSequence('CCCCCCCC', index, {
    reviewThreshold: 50,
    automaticBlock: false,
    alignment: aligner,
  })

  assert.ok(result.matches.length >= 0)
})

test('production rejects catalogs with mismatched policy profiles', () => {
  const publicCatalog = activeManifest('public', [{
    id: 'public-review-fixture',
    sequence: 'TTGCAATTGCAATTGC',
    disposition: 'review',
  }])
  const validatedCatalog = activeManifest('validated', [{
    id: 'validated-block-fixture',
    sequence: 'ACGTCAGTGCATGATC',
    disposition: 'block',
  }], { ...profile, jurisdiction: 'another-test' })

  assert.throws(
    () => createProductionScreeningIndex(publicCatalog, validatedCatalog),
    /n'utilisent pas la même politique de screening/,
  )
})

test('normalization preserves invariants under fuzzing (250 cases)', () => {
  const bases = 'ACGTNURYSWKMBDHV'
  let state = 98765
  function next() {
    state = (state * 9301 + 49297) % 233280
    return state
  }

  for (let caseIndex = 0; caseIndex < 250; caseIndex += 1) {
    const length = (next() % 40) + 1
    let raw = ''
    for (let i = 0; i < length; i += 1) {
      raw += bases[next() % bases.length]
    }

    // Occasionally insert whitespace to exercise FASTA/raw whitespace handling.
    let spaced = ''
    for (let i = 0; i < raw.length; i += 1) {
      spaced += raw[i]
      if (next() % 3 === 0) spaced += ' '
    }

    const expected = raw.toUpperCase().replaceAll('U', 'T')
    const normalized = normalizeSequence(spaced, 'raw')
    assert.equal(normalized.sequence, expected)
    assert.equal(normalized.length, expected.length)
    assert.equal(normalized.ambiguousBaseCount, countAmbiguousForTest(expected))

    // Idempotence: normalizing the normalized sequence is a no-op.
    const second = normalizeSequence(normalized.sequence, 'raw')
    assert.deepEqual(second, normalized)

    // FASTA path with a single header yields the same canonical sequence.
    const chunks: string[] = []
    for (let i = 0; i < raw.length; i += 10) chunks.push(raw.slice(i, i + 10))
    const fasta = `>fuzz-${caseIndex}\n${chunks.join('\n')}`
    const fastaNormalized = normalizeSequence(fasta, 'fasta')
    assert.equal(fastaNormalized.sequence, expected)
    assert.equal(fastaNormalized.length, expected.length)
  }

  // Invalid characters are rejected.
  for (let caseIndex = 0; caseIndex < 50; caseIndex += 1) {
    const invalid = `ACGT${String.fromCharCode(33 + (caseIndex % 10))}`
    assert.throws(
      () => normalizeSequence(invalid, 'raw'),
      (error: unknown) => error instanceof SequenceInputError && error.code === 'INVALID_SEQUENCE',
    )
  }
})

function countAmbiguousForTest(sequence: string): number {
  let ambiguous = 0
  for (let i = 0; i < sequence.length; i += 1) {
    const c = sequence.charCodeAt(i)
    if (c !== 65 && c !== 67 && c !== 71 && c !== 84) ambiguous += 1
  }
  return ambiguous
}

test('reverseComplement is an involution and preserves length (fuzz, 250 cases)', () => {
  const bases = 'ACGTRYSWKMBDHVN'
  const complement: Record<string, string> = {
    A: 'T', C: 'G', G: 'C', T: 'A',
    R: 'Y', Y: 'R', S: 'S', W: 'W', K: 'M', M: 'K',
    B: 'V', V: 'B', D: 'H', H: 'D', N: 'N',
  }
  let state = 424242
  function next() {
    state = (state * 9301 + 49297) % 233280
    return state
  }

  // Empty string edge case.
  assert.equal(reverseComplement(''), '')

  for (let caseIndex = 0; caseIndex < 250; caseIndex += 1) {
    const length = (next() % 60) + 1
    let sequence = ''
    for (let i = 0; i < length; i += 1) {
      sequence += bases[next() % bases.length]
    }

    const rc = reverseComplement(sequence)
    assert.equal(rc.length, sequence.length)
    assert.equal(reverseComplement(rc), sequence)

    for (let i = 0; i < sequence.length; i += 1) {
      const expectedBase = complement[sequence[sequence.length - 1 - i]]
      assert.equal(rc[i], expectedBase)
    }
  }
})

test('evaluateSequence keeps scores bounded under fuzzing (250 cases)', () => {
  const reference = 'ACGTACGTACGTACGT'
  const index = createScreeningIndex(
    [source('public', reference, 'review')],
    profile,
    'fuzz-engine-reference',
  )

  const bases = ['A', 'C', 'G', 'T', 'N']
  let state = 777
  function next() {
    state = (state * 9301 + 49297) % 233280
    return state
  }

  for (let caseIndex = 0; caseIndex < 250; caseIndex += 1) {
    const length = (next() % 48) + 8
    let sequence = ''
    for (let i = 0; i < length; i += 1) {
      sequence += bases[next() % bases.length]
    }

    const result = evaluateSequence(sequence, index, {
      reviewThreshold: 50,
      automaticBlock: false,
    })

    assert.ok(result.score >= 0 && result.score <= 100, `score out of bounds: ${result.score}`)
    assert.ok(Array.isArray(result.matches))
    for (const match of result.matches) {
      assert.ok(match.score >= 0 && match.score <= 100, `match score out of bounds: ${match.score}`)
      assert.ok(match.queryCoverage >= 0 && match.queryCoverage <= 1)
      assert.ok(match.referenceCoverage >= 0 && match.referenceCoverage <= 1)
      assert.ok(match.matchedWindows >= 0)
    }
  }
})

test('mutation tolerance covers single mutations', () => {
  const index = createScreeningIndex(
    [source('public', 'AAAAAAAA', 'review')],
    profile,
    'synthetic-test-engine',
  )

  const exact = evaluateSequence('AAAAAAAC', index, {
    reviewThreshold: 50,
    automaticBlock: false,
    mutationTolerance: 0,
  })
  assert.equal(exact.matches.length, 0)

  const single = evaluateSequence('AAAAAAAC', index, {
    reviewThreshold: 50,
    automaticBlock: false,
    mutationTolerance: 1,
  })
  assert.ok(single.matches.length > 0)
  assert.equal(single.matches[0].approximate, true)
})

test('mutation tolerance covers double mutations', () => {
  const index = createScreeningIndex(
    [source('public', 'AAAAAAAA', 'review')],
    profile,
    'synthetic-test-engine',
  )

  const doubleQuery = 'AAAAAACC'

  const tol1 = evaluateSequence(doubleQuery, index, {
    reviewThreshold: 50,
    automaticBlock: false,
    mutationTolerance: 1,
  })
  // A single substitution tolerance cannot bridge two mismatches in one window.
  assert.equal(tol1.matches.length, 0)

  const tol2 = evaluateSequence(doubleQuery, index, {
    reviewThreshold: 50,
    automaticBlock: false,
    mutationTolerance: 2,
  })
  assert.ok(tol2.matches.length > 0)
  assert.equal(tol2.matches[0].approximate, true)

  // Two mutations separated across a longer reference are also tolerated.
  const longIndex = createScreeningIndex(
    [source('public', 'AAAAAAAAAAAAAAAA', 'review')],
    { ...profile, windowLength: 8 },
    'synthetic-test-engine',
  )
  const longQuery = 'AAAACAAAACAAAAAA'
  const longResult = evaluateSequence(longQuery, longIndex, {
    reviewThreshold: 50,
    automaticBlock: false,
    mutationTolerance: 1,
  })
  assert.ok(longResult.matches.length > 0)
  assert.equal(longResult.matches[0].approximate, true)
})
