import assert from 'node:assert/strict'
import { test } from 'node:test'
import { advanceFlightMultiplier } from '../src/flightMotion.ts'

test('flight animation advances smoothly below confirmed values despite polling jitter', () => {
  let value = 1
  let changes = 0
  for (let frame = 1; frame <= 180; frame++) {
    const confirmedTime = Math.max(0, Math.floor((frame * 16) / 200) * 200)
    const confirmed = Math.exp(confirmedTime / 8500)
    const next = advanceFlightMultiplier(value, confirmed, 16)
    assert.ok(next >= value, 'must never run backward')
    assert.ok(next <= confirmed, 'must never exceed the last confirmed value')
    if (next > value) changes++
    value = next
  }
  assert.ok(changes > 140, `expected continuous movement; got ${changes} moving frames`)
})

test('stale or delayed updates cannot push animation past confirmation', () => {
  let value = 1
  for (let frame = 0; frame < 1000; frame++) {
    value = advanceFlightMultiplier(value, 1.5, 16)
    assert.ok(value <= 1.5)
  }
  const before = value
  const delayedFrame = advanceFlightMultiplier(before, 2, 60_000)
  const ordinaryFrame = advanceFlightMultiplier(before, 2, 40)
  assert.equal(delayedFrame, ordinaryFrame)
  assert.ok(delayedFrame >= before && delayedFrame <= 2)
})