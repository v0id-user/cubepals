// SPDX-FileCopyrightText: 2026 The Cubepals Authors
//
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The server list's line for a waking server: about how long is left of its measured wake, counted
 * from when the edge first saw it waking, and nothing it can't stand behind (`waking-line.ts`).
 */
import { describe, expect, test } from 'bun:test'
import { MINUTE_MS, SECOND_MS } from '../../packages/contracts/src/durations.ts'
import { RESTARTING, RESTORING, WAKING, WakingLine, wakingLine, wakingNotice } from './waking-line.ts'

/** A wake with a time, as its route says it. */
const WAKE = { wakeSeconds: 37 }

describe('a waking server’s line', () => {
  test('says about how long is left of its measured wake, rounded as the server page rounds it', () => {
    expect(wakingNotice(2, 0)).toBe('Waking your world · about 2 seconds')
    expect(wakingNotice(1, 0)).toBe('Waking your world · about 1 second')
    expect(wakingNotice(37, 0)).toBe('Waking your world · about 40 seconds')
    expect(wakingNotice(37, 10 * SECOND_MS)).toBe('Waking your world · about 30 seconds')
    expect(wakingNotice(74, 0)).toBe('Waking your world · about 75 seconds')
    expect(wakingNotice(300, 0)).toBe('Waking your world · about 5 minutes')
  })

  test('says no time without a measurement, or once the wait runs past it', () => {
    expect(wakingNotice(undefined, 0)).toBe(WAKING)
    expect(wakingNotice(2, 2 * SECOND_MS)).toBe(WAKING)
    expect(wakingNotice(37, MINUTE_MS)).toBe(WAKING)
  })
})

describe('the line by hostname', () => {
  test('counts down from when this edge first saw the server waking', () => {
    let now = 1_000_000
    const line = new WakingLine('', () => now)
    expect(line.of('a.play.test', true, WAKE)).toBe('Waking your world · about 40 seconds')
    now += 20 * SECOND_MS
    expect(line.of('a.play.test', true, WAKE)).toBe('Waking your world · about 20 seconds')
    expect(line.of('b.play.test', true, WAKE)).toBe('Waking your world · about 40 seconds')
  })

  test('is null for a server that isn’t waking, and starts over at its next wake', () => {
    let now = 1_000_000
    const line = new WakingLine('', () => now)
    line.of('a.play.test', true, WAKE)
    now += 30 * SECOND_MS
    expect(line.of('a.play.test', false, WAKE)).toBeNull()
    expect(line.of('a.play.test', true, WAKE)).toBe('Waking your world · about 40 seconds')
  })

  test('a server that ran since counts its next wake down afresh, however soon it comes', () => {
    let now = 1_000_000
    const line = new WakingLine('', () => now)
    line.of('a.play.test', true, WAKE)
    line.of('b.play.test', true, WAKE)
    line.of('c.play.test', true, WAKE)
    now += 30 * SECOND_MS
    // The routes say a runs now and b still wakes; c is waking by a ping's ask alone.
    line.keep(
      [{ hostname: 'b.play.test', waking: true }, { hostname: 'a.play.test' }],
      (name) => name === 'c.play.test',
    )
    expect(line.of('a.play.test', true, WAKE)).toBe('Waking your world · about 40 seconds')
    expect(line.of('b.play.test', true, WAKE)).toBe('Waking your world · about 7 seconds')
    expect(line.of('c.play.test', true, WAKE)).toBe('Waking your world · about 7 seconds')
  })

  test('a wake its route never said had ended is forgotten after a while', () => {
    let now = 1_000_000
    const line = new WakingLine('', () => now)
    line.of('a.play.test', true, WAKE)
    now += 20 * MINUTE_MS
    expect(line.of('a.play.test', true, WAKE)).toBe('Waking your world · about 40 seconds')
  })

  test('says an operator’s own words when they are set', () => {
    const line = new WakingLine('Waking up · hold on')
    expect(line.of('a.play.test', true, WAKE)).toBe('Waking up · hold on')
    expect(line.of('a.play.test', false, WAKE)).toBeNull()
  })
})

describe('a restarting server’s line', () => {
  test('says it restarts while its route says so, whether or not anyone is waking it', () => {
    const line = new WakingLine('')
    line.keep([{ hostname: 'a.play.test', state: 'restarting' }, { hostname: 'b.play.test' }], () => false)
    expect(line.of('a.play.test', false)).toBe(RESTARTING)
    expect(line.of('a.play.test', true, WAKE)).toBe(RESTARTING)
    expect(line.of('b.play.test', false, WAKE)).toBeNull()
  })

  test('is a wake’s line again once its route no longer says it restarts', () => {
    let now = 1_000_000
    const line = new WakingLine('', () => now)
    line.keep([{ hostname: 'a.play.test', state: 'restarting' }], () => false)
    expect(line.of('a.play.test', true, WAKE)).toBe(RESTARTING)
    line.keep([{ hostname: 'a.play.test', state: 'asleep', waking: true }], () => false)
    expect(line.of('a.play.test', true, WAKE)).toBe('Waking your world · about 40 seconds')
    now += 20 * SECOND_MS
    line.keep([{ hostname: 'a.play.test' }], () => false)
    expect(line.of('a.play.test', false, WAKE)).toBeNull()
  })

  test('the agent’s says what the restarting notice says, where no operator says otherwise', () => {
    expect(RESTARTING).toBe('Restarting · back in a moment')
    wakingLine.keep([{ hostname: 'a.play.test', state: 'restarting' }], () => false)
    expect(wakingLine.of('a.play.test', false)).toBe(RESTARTING)
    wakingLine.keep([], () => false)
    expect(wakingLine.of('a.play.test', false)).toBeNull()
  })

  test('says an operator’s own words for a restart when they are set', () => {
    const line = new WakingLine('Waking up · hold on', Date.now, 'Back soon')
    line.keep([{ hostname: 'a.play.test', state: 'restarting' }], () => false)
    expect(line.of('a.play.test', true, WAKE)).toBe('Back soon')
    expect(line.of('b.play.test', true, WAKE)).toBe('Waking up · hold on')
  })
})

test('a world back from rest is said to be restored, with its time while it lasts', () => {
  let now = 0
  const line = new WakingLine('', () => now)
  const rest = { wakeSeconds: 200, fromRest: true } as const
  expect(line.of('a.play.test', true, rest)).toBe('Restoring your world · about 3 minutes')
  now += 150 * SECOND_MS
  expect(line.of('a.play.test', true, rest)).toBe('Restoring your world · about 50 seconds')
  now += MINUTE_MS
  expect(line.of('a.play.test', true, rest)).toBe(RESTORING)
  expect(line.of('b.play.test', true, { fromRest: true })).toBe(RESTORING)
})
