// SPDX-FileCopyrightText: 2026 The Cubepals Authors
//
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The waiting room: holds a join while its server wakes, then passes it on, or turns it away saying
 * why (`turned-away.ts`). Not for which joins come here, or for the ask that wakes a server: both
 * are the agent's.
 */
import type { Socket } from 'node:net'
import type { EdgeRoutes, WakeClaim, WakeResult } from '@blockly/contracts/edge'
import { readProxyHeader } from '../../packages/contracts/src/proxy-header.ts'
import { env } from './env.ts'
import { pipe, type Timeouts } from './front.ts'
import { forServer, sourceOf } from './header.ts'
import { Held, LOGIN_QUERIES, sendAway, turnAway } from './hold.ts'
import { JoinTrace } from './join-trace.ts'
import { holdBegun } from './metrics.ts'
import { hostnameOf, type Join } from './notice.ts'
import { refusal, TURNED_AWAY, whyNot } from './turned-away.ts'
import { sourceKey, type Visits } from './visits.ts'
import { wakeWhile } from './wake-while.ts'

/** How long the waiting room holds a join for its server to come up, before asking for another try. */
const HOLD_MS = Number(env('WAKE_HOLD_MS', '180000'))

/** What the waiting room reaches outside itself. */
export interface Room {
  /** Asks for the wake of `hostname`'s server, for a join that `said` who it is. */
  wakeOnce: (hostname: string, said: WakeClaim) => Promise<WakeResult>
  /** Every route the edge holds now. */
  routes: () => EdgeRoutes['routes']
  visits: Visits
  timeouts: Timeouts
}

/** Holds `join` until its server is up, then passes it on; or turns it away, saying why. */
export async function hold(room: Room, client: Socket, join: Join, header: Uint8Array | null): Promise<void> {
  const held = new Held(join)
  if (held.refused) return void client.destroy()
  const ended = holdBegun()
  // One line per held join, as it ends (`join-trace.ts`), and its visit (`visits.ts`).
  const trace = new JoinTrace(hostnameOf(join))
  const visit = heldVisit(room.visits, header)
  visit.seen({ path: 'held' })
  client.once('close', () =>
    console.error(
      JSON.stringify({
        join: trace.record({ fromPlayer: client.bytesRead, toPlayer: client.bytesWritten }),
      }),
    ),
  )
  client.on('data', (chunk: Buffer) => held.receive(chunk) || sendAway(client, TURNED_AWAY.starting))
  // A client from before 1.13 can't be spoken to while it waits, so it waits only as long as it would.
  const speaks = join.protocol >= LOGIN_QUERIES
  const keepAlive = speaks ? setInterval(() => client.write(held.ask()), 10_000) : undefined
  const said = { name: await nameOf(client, held), address: sourceOf(header) ?? undefined }
  trace.named(said.name)
  trace.mark('wakeAsked')
  visit.seen({ wakeAskedAt: new Date().toISOString() })
  const asking = {
    ask: () => room.wakeOnce(hostnameOf(join), said),
    gone: () => client.destroyed,
    now: Date.now,
    sleep: Bun.sleep,
  }
  const result = await wakeWhile(asking, Date.now() + (speaks ? HOLD_MS : 0)).finally(() =>
    clearInterval(keepAlive),
  )
  const ready = result?.outcome === 'ready'
  visit.seen({
    ...(result !== null && 'wakeOperationId' in result ? { wakeOperationId: result.wakeOperationId } : {}),
    ...(ready ? { readyAt: new Date().toISOString() } : {}),
  })
  if (client.destroyed) {
    ended('gave_up')
    return visit.ended('gave_up_waiting')
  }
  if (result?.outcome === 'ready') trace.mark('up')
  if (result?.outcome === 'ready' && (await settle(client, held))) {
    client.removeAllListeners('data')
    pipe(
      client,
      result.destination,
      forServer(result.proxyProtocol === true, header, held.replay()),
      room.timeouts,
    )
    trace.mark('forwarded')
    trace.ended('let in')
    ended('let_in')
    visit.ended(null)
    return
  }
  const route = room.routes().find((r) => r.hostname === hostnameOf(join))
  trace.ended(`turned away: ${whyNot(result)}`)
  ended(client.destroyed ? 'gave_up' : 'turned_away', whyNot(result))
  visit.ended(client.destroyed ? 'gave_up_waiting' : `refused:${whyNot(result)}`)
  client.end(turnAway(refusal(result, route)))
}

/**
 * The visit of a held join, found by the source in the PROXY header it came with: what the waiting
 * room saw of it goes on it, and it is sent once the join is handed over (`ended(null)`, as it is
 * piped) or turned away, with why.
 */
function heldVisit(visits: Visits, header: Uint8Array | null) {
  const read = header === null ? null : readProxyHeader(header)
  const from = read !== null && typeof read === 'object' ? read.source : undefined
  const source = from ? sourceKey(from.address, from.port) : null
  return {
    seen: (fields: Parameters<Visits['update']>[1]) => source !== null && visits.update(source, fields),
    ended: (why: string | null) => {
      if (source === null) return
      visits.update(source, why === null ? { handedAt: new Date().toISOString() } : { leftReason: why })
      // Handed over: what the wait itself was quiet is no sign of the player's connection.
      if (why === null) visits.handedOver(source)
      visits.open(source)
    },
  }
}

/**
 * The name a held join gave in its Login Start, which a client sends with its handshake: waited
 * for a moment, and left out where none came, or one longer than a name can be.
 */
async function nameOf(client: Socket, held: Held): Promise<string | undefined> {
  const deadline = Date.now() + 2_000
  while (held.name === undefined && !client.destroyed && Date.now() < deadline) await Bun.sleep(50)
  const { name } = held
  return typeof name === 'string' && name.length <= 16 ? name : undefined
}

/** Waits for the client to answer the hold's last queries, which the server must never get. */
async function settle(client: Socket, held: Held): Promise<boolean> {
  const deadline = Date.now() + 5_000
  while (!held.settled && !client.destroyed && Date.now() < deadline) await Bun.sleep(50)
  return held.settled && !client.destroyed
}
