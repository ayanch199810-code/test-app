import assert from 'node:assert/strict'
import { test } from 'node:test'
import { advanceFlightMultiplier, CURVE_TIME_MS } from '../src/flightMotion.ts'

test('flight animation advances continuously when confirmed samples remain unchanged', () => {
  let value = 1
  for (let frame = 1; frame <= 180; frame++) {
    const next = advanceFlightMultiplier(value, 1, 16)
    assert.ok(next > value, 'must keep moving without waiting for another sample')
    assert.ok(next <= 20, 'must respect the flight multiplier cap')
    value = next
  }
  assert.ok(Math.abs(value - Math.exp(180 * 16 / CURVE_TIME_MS)) < 1e-10)
})

test('animation adjusts toward newer confirmed values without going backward or above the cap', () => {
  const before = 1.1
  const delayedFrame = advanceFlightMultiplier(before, 2, 60_000)
  const ordinaryFrame = advanceFlightMultiplier(before, 2, 40)
  assert.equal(delayedFrame, ordinaryFrame)
  assert.ok(delayedFrame > before && delayedFrame < 2)
  assert.ok(advanceFlightMultiplier(before, 2, 16) > advanceFlightMultiplier(before, 1, 16))
  assert.ok(advanceFlightMultiplier(before, 1, 16) > before)
  assert.equal(advanceFlightMultiplier(19.999, 20, 40), 20)
  assert.equal(advanceFlightMultiplier(20, 20, 40), 20)
})