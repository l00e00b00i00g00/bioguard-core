import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createScreeningIndex,
  evaluateSequence,
  type ScreeningProfile,
  type ScreeningReferenceSource,
} from '../src/screening-engine'

const profile: ScreeningProfile = {
  windowLength: 8,
  reviewThreshold: 50,
  blockThreshold: 90,
  policyVersion: 'mutation-test-v1',
  jurisdiction: 'test',
}

function source(
  kind: ScreeningReferenceSource['kind'],
  sequence: string,
  disposition: 'block' | 'review',
): ScreeningReferenceSource {
  return {
    kind,
    name: `${kind} mutation tolerance fixture`,
    version: 'mutation-test-v1',
    records: [{ sequence, disposition }],
  }
}

test('mutation tolerance defaults to exact matching (no approximate matches)', () => {
  const index = createScreeningIndex(
    [source('public', 'AAAAAAAA', 'review')],
    profile,
    'mutation-tolerance-default',
  )

  const exact = evaluateSequence('AAAAAAAA', index, {
    reviewThreshold: 50,
    automaticBlock: false,
  })
  assert.ok(exact.matches.length > 0)
  assert.equal(exact.matches[0].approximate, false)

  const mutated = evaluateSequence('AAAAAAAC', index, {
    reviewThreshold: 50,
    automaticBlock: false,
  })
  assert.equal(mutated.matches.length, 0)
})

test('mutation tolerance 1 detects a single substitution and marks it approximate', () => {
  const index = createScreeningIndex(
    [source('public', 'AAAAAAAA', 'review')],
    profile,
    'mutation-tolerance-single',
  )

  const result = evaluateSequence('AAAAAAAC', index, {
    reviewThreshold: 50,
    automaticBlock: false,
    mutationTolerance: 1,
  })

  assert.ok(result.matches.length > 0)
  assert.equal(result.matches[0].approximate, true)
})

test('mutation tolerance 1 does not bridge two substitutions in one window', () => {
  const index = createScreeningIndex(
    [source('public', 'AAAAAAAA', 'review')],
    profile,
    'mutation-tolerance-single-limit',
  )

  const result = evaluateSequence('AAAAAACC', index, {
    reviewThreshold: 50,
    automaticBlock: false,
    mutationTolerance: 1,
  })

  assert.equal(result.matches.length, 0)
})

test('mutation tolerance 2 detects two substitutions in one window', () => {
  const index = createScreeningIndex(
    [source('public', 'AAAAAAAA', 'review')],
    profile,
    'mutation-tolerance-double',
  )

  const result = evaluateSequence('AAAAAACC', index, {
    reviewThreshold: 50,
    automaticBlock: false,
    mutationTolerance: 2,
  })

  assert.ok(result.matches.length > 0)
  assert.equal(result.matches[0].approximate, true)
})

test('mutation tolerance covers substitutions at any window position', () => {
  const index = createScreeningIndex(
    [source('public', 'AAAAAAAA', 'review')],
    profile,
    'mutation-tolerance-position',
  )

  for (const query of ['CAAAAAAA', 'AAAACAAA', 'AAAAAAAC']) {
    const result = evaluateSequence(query, index, {
      reviewThreshold: 50,
      automaticBlock: false,
      mutationTolerance: 1,
    })
    assert.ok(result.matches.length > 0, `expected match for ${query}`)
    assert.equal(result.matches[0].approximate, true)
  }
})

test('mutation tolerance detects separated mutations across a longer reference', () => {
  const longIndex = createScreeningIndex(
    [source('public', 'AAAAAAAAAAAAAAAA', 'review')],
    { ...profile, windowLength: 8 },
    'mutation-tolerance-separated',
  )

  const result = evaluateSequence('AAAACAAAACAAAAAA', longIndex, {
    reviewThreshold: 50,
    automaticBlock: false,
    mutationTolerance: 1,
  })

  assert.ok(result.matches.length > 0)
  assert.equal(result.matches[0].approximate, true)
})

test('exact matches remain non-approximate even with tolerance enabled', () => {
  const index = createScreeningIndex(
    [source('public', 'AAAAAAAA', 'review')],
    profile,
    'mutation-tolerance-exact-flag',
  )

  const result = evaluateSequence('AAAAAAAA', index, {
    reviewThreshold: 50,
    automaticBlock: false,
    mutationTolerance: 2,
  })

  assert.ok(result.matches.length > 0)
  assert.equal(result.matches[0].approximate, false)
})

test('mutation tolerance preserves reference disposition (restricted match)', () => {
  const index = createScreeningIndex(
    [source('validated', 'AAAAAAAA', 'block')],
    profile,
    'mutation-tolerance-disposition',
  )

  const result = evaluateSequence('AAAAAAAC', index, {
    reviewThreshold: 50,
    automaticBlock: true,
    mutationTolerance: 1,
  })

  assert.ok(result.matches.length > 0)
  assert.equal(result.matches[0].approximate, true)
  assert.equal(result.decision, 'REJECTED')
  assert.equal(result.reasonCode, 'RESTRICTED_MATCH_BLOCKED')
})

test('mutation tolerance is clamped to the supported range', () => {
  const index = createScreeningIndex(
    [source('public', 'AAAAAAAA', 'review')],
    profile,
    'mutation-tolerance-clamp',
  )

  const negative = evaluateSequence('AAAAAAAC', index, {
    reviewThreshold: 50,
    automaticBlock: false,
    mutationTolerance: -5,
  })
  assert.equal(negative.matches.length, 0)

  const clampedDouble = evaluateSequence('AAAAAACC', index, {
    reviewThreshold: 50,
    automaticBlock: false,
    mutationTolerance: 99,
  })
  assert.ok(clampedDouble.matches.length > 0)

  const triple = evaluateSequence('AAAAACCC', index, {
    reviewThreshold: 50,
    automaticBlock: false,
    mutationTolerance: 99,
  })
  assert.equal(triple.matches.length, 0)
})

test('mutation tolerance does not match when sequence is too short', () => {
  const index = createScreeningIndex(
    [source('public', 'AAAAAAAA', 'review')],
    profile,
    'mutation-tolerance-short',
  )

  const result = evaluateSequence('AAAA', index, {
    reviewThreshold: 50,
    automaticBlock: false,
    mutationTolerance: 2,
  })

  assert.equal(result.reasonCode, 'SEQUENCE_TOO_SHORT')
  assert.equal(result.matches.length, 0)
})

test('mutation tolerance is deterministic across repeated calls', () => {
  const index = createScreeningIndex(
    [source('public', 'AAAAAAAA', 'review')],
    profile,
    'mutation-tolerance-determinism',
  )

  const first = evaluateSequence('AAAAAAAC', index, {
    reviewThreshold: 50,
    automaticBlock: false,
    mutationTolerance: 1,
  })
  const second = evaluateSequence('AAAAAAAC', index, {
    reviewThreshold: 50,
    automaticBlock: false,
    mutationTolerance: 1,
  })

  assert.deepEqual(first, second)
})
