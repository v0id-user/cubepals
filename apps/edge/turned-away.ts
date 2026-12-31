// SPDX-FileCopyrightText: 2026 The Cubepals Authors
//
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What a join that can't go on hears, by why. Not for what a player hears while they wait
 * (`hold.ts`), or for how long that is (`waiting-room.ts`).
 */
import type { EdgeRoutes, WakeResult } from '@blockly/contracts/edge'
import { env } from './env.ts'
import type { NoticeText } from './notice.ts'
import { resting, restingJoin } from './resting.ts'

export const RESTARTING = {
  status: env('RESTARTING_MOTD', 'Restarting · back in a moment'),
  join: env('RESTARTING_JOIN', 'Restarting · join again in a moment'),
} satisfies NoticeText
/** What a held join is told when it can't go on, by why. Every one of them reaches a player. */
export const TURNED_AWAY = {
  starting: env('STILL_STARTING_JOIN', 'Still starting · join again in a moment'),
  // A start that waited on other work on the server, which a login screen has no room to say.
  rest: env('STILL_RESTING_JOIN', 'Still saving this server’s world · join again in a moment'),
  stop: env('STILL_STOPPING_JOIN', 'Still going to sleep · join again in a moment'),
  backup: env('STILL_BACKING_UP_JOIN', 'Still taking a backup · join again in a moment'),
  restarting: RESTARTING.join,
  unreachable: env('UNREACHABLE_JOIN', 'Couldn’t start this server just now · join again in a moment'),
  failed: env('FAILED_JOIN', 'Couldn’t start this server just now · try again in a minute'),
  broken: env('REFUSED_JOIN', 'This server can’t start right now · its owner can see why on Cubepals'),
  unknown: env('UNKNOWN_JOIN', 'There’s no Cubepals server at this address'),
  deleted: env('DELETED_JOIN', 'This server was deleted'),
  paused: env('PAUSED_JOIN', 'Cubepals isn’t starting servers right now · try again soon'),
  suspended: env('REFUSED_JOIN', 'This server can’t start right now · its owner can see why on Cubepals'),
  quota: env('REFUSED_JOIN', 'This server can’t start right now · its owner can see why on Cubepals'),
  asleep: env('ASLEEP_JOIN', 'This server is asleep right now · try again later'),
} as const

/**
 * What a held join that can't go on is told. Refused for the free trial played out, it hears whose
 * server it reached (`resting.ts`); refused for anything else, why, in a line.
 */
export function refusal(result: WakeResult | null, route: EdgeRoutes['routes'][number] | undefined): string {
  if (result?.outcome !== 'denied' || result.reason !== 'quota') return TURNED_AWAY[whyNot(result)]
  return result.trialOver === true || resting(route)
    ? restingJoin(result.name ?? route?.name)
    : TURNED_AWAY.quota
}

/** Why a held join can't go on, as the player is told it; null is a control plane that didn't answer. */
export function whyNot(result: WakeResult | null): keyof typeof TURNED_AWAY {
  if (result === null) return 'unreachable'
  if (result.outcome === 'denied') return result.reason
  if (result.outcome === 'starting') return result.behind ?? 'starting'
  if (result.outcome === 'asleep') return 'asleep'
  return result.outcome === 'restarting' ? 'restarting' : 'starting'
}
