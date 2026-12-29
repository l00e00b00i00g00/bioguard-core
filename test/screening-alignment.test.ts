import assert from 'node:assert/strict'
import test from 'node:test'
import { SmithWatermanAligner } from '../src/screening-alignment'

test('smith-waterman aligns identical sequences', () => {
  const aligner = new SmithWatermanAligner()
  const result = aligner.align('ACGT', 'ACGT')
  assert.ok(result.score > 0)
  assert.equal(result.identity, 1)
})

test('smith-waterman handles empty query', () => {
  const aligner = new SmithWatermanAligner()
  const result = aligner.align('', 'ACGT')
  assert.equal(result.score, 0)
})