// SPDX-FileCopyrightText: 2026 The Cubepals Authors
//
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The line for a sleeping server on its way up, in the server list and to a join that waits on it:
 * that it is waking, or that its world is being restored from rest, and about how long is left of a
 * wake its way, as the control plane reckons it (`EdgeRoute.wakeSeconds`), counted from when this edge first saw it waking. Without a measurement, or once the wait runs
 * past it, the line says only that it is waking: never a time nobody measured, never zero. A server
 * restarting, as its route says, is said to be: its route leads to the sleeping notice too, which
 * holds its joins until it is back (`mappings.ts`).
 *
 * Not for whether a server is waking (the routes and ping wakes say), or for the line's place in
 * the list (`asleep.ts`).
 */
import type { EdgeRoute } from '@blockly/contracts/edge'
import { MINUTE_MS, SECOND_MS } from '../../packages/contracts/src/durations.ts'

/** What a waking server's line starts with. */
export const WAKING = 'Waking your world'

/** What the line of one whose world comes back from rest starts with, as its page on the site says it. */
export const RESTORING = 'Restoring your world'

/** What a restarting server's line says, where the operator sets nothing else. */
export const RESTARTING = 'Restarting · back in a moment'

/** A wake seen longer ago than this is a new one: its route never said it had stopped waking. */
const FORGOTTEN_MS = 15 * MINUTE_MS

/** About how long `seconds` is, as the server page's countdown rounds it: by fives past ten. */
function about(seconds: number): string {
  if (seconds <= 10) return `about ${seconds} second${seconds === 1 ? '' : 's'}`
  if (seconds < 120) return `about ${Math.ceil(seconds / 5) * 5} seconds`
  return `about ${Math.round(seconds / 60)} minutes`
}

/** The line, opening with `words`, for a wake that takes `seconds` in all, `elapsedMs` in. */
export function wakingNotice(seconds: number | undefined, elapsedMs: number, words = WAKING): string {
  if (seconds === undefined) return words
  const left = Math.ceil(seconds - elapsedMs / SECOND_MS)
  return left < 1 ? words : `${words} · ${about(left)}`
}

/** What a server's route says of its wake. */
type Wake = Pick<EdgeRoute, 'wakeSeconds' | 'fromRest'>

/** When each hostname was first seen waking, by this edge, so each ping counts down from there. */
export class WakingLine {
  readonly #since = new Map<string, number>()
  /** Hostnames whose routes last said their servers restart. */
  #restarting = new Set<string>()
  readonly #fixed: string
  readonly #now: () => number
  readonly #restartingLine: string

  /**
   * `fixed`: an operator's own words, said instead of the countdown; empty for the countdown.
   * `restarting`: what a restarting server's line says.
   */
  constructor(fixed: string, now: () => number = Date.now, restarting = RESTARTING) {
    this.#fixed = fixed
    this.#now = now
    this.#restartingLine = restarting
  }

  /**
   * The line for `hostname`'s server: that it restarts, while its route says so; else null while it
   * isn't waking, which forgets when it began.
   */
  of(hostname: string, waking: boolean, wake: Wake = {}): string | null {
    if (this.#restarting.has(hostname)) return this.#restartingLine
    if (!waking) {
      this.#since.delete(hostname)
      return null
    }
    const now = this.#now()
    const seen = this.#since.get(hostname)
    const since = seen === undefined || now - seen > FORGOTTEN_MS ? now : seen
    this.#since.set(hostname, since)
    if (this.#fixed !== '') return this.#fixed
    return wakingNotice(wake.wakeSeconds, now - since, wake.fromRest ? RESTORING : WAKING)
  }

  /**
   * Takes which servers restart from their routes, and forgets each wake whose server is waking no
   * more by its route, nor by a ping's ask (`stillWaking`): one that ran since counts its next wake
   * down afresh, however soon it comes.
   */
  keep(
    routes: readonly { hostname: string; state?: string; waking?: true }[],
    stillWaking: (hostname: string) => boolean,
  ): void {
    this.#restarting = new Set(routes.filter((r) => r.state === 'restarting').map((r) => r.hostname))
    const waking = new Set(routes.filter((r) => r.waking === true).map((r) => r.hostname))
    for (const hostname of this.#since.keys())
      if (!waking.has(hostname) && !stillWaking(hostname)) this.#since.delete(hostname)
  }
}

/**
 * The agent's: an operator's own words in `WAKING_MOTD` instead of the countdown, where set, and
 * in `RESTARTING_MOTD` for a restart, as the restarting notice reads them too.
 */
export const wakingLine = new WakingLine(
  process.env.WAKING_MOTD ?? '',
  Date.now,
  process.env.RESTARTING_MOTD ?? RESTARTING,
)
