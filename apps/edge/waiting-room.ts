// SPDX-FileCopyrightText: 2026 The Cubepals Authors
//
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The waiting room: holds a join while its server wakes, telling the player how long
 * (`held-words.ts`), then lets it in, or turns it away saying why (`turned-away.ts`). A join still
 * in its login is passed on to the server. One moved to the dialog had its login finished here, so
 * it is sent back to the address it dialled and joins the server afresh (docs/held-dialog.md).
 * Not for which joins come here, or for the ask that wakes a server: both are the agent's.
 */
import type { Socket } from 'node:net'
import type { EdgeRoutes, WakeClaim, WakeResult } from '@blockly/contracts/edge'
import { SECOND_MS } from '../../packages/contracts/src/durations.ts'
import { readProxyHeader } from '../../packages/contracts/src/proxy-header.ts'
import { GAME_PORT } from '../control/src/minecraft/ports.ts'
import { type DialogHold, portOf } from './dialog-hold.ts'
import { env } from './env.ts'
import { transferAddress } from './forwarding.ts'
import { pipe, type Timeouts } from './front.ts'
import { forServer, sourceOf } from './header.ts'
import { speakWhile } from './held-words.ts'
import { Held, LOGIN_QUERIES, sendAway, turnAway } from './hold.ts'
import { JoinTrace } from './join-trace.ts'
import { holdBegun } from './metrics.ts'
import { hostnameOf, type Join } from './notice.ts'
import { refusal, TURNED_AWAY, whyNot } from './turned-away.ts'
import { sourceKey, type Visits } from './visits.ts'
import { holdMs, wakeWhile } from './wake-while.ts'
import { WAKING, wakingLine } from './waking-line.ts'

/** The least the waiting room holds a join for its server to come up, before asking for another try (`holdMs`). */
const HOLD_MS = Number(env('WAKE_HOLD_MS', '180000'))
/** How long a client told to go on (its last answers, its login acknowledged, its transfer) has to. */
const SETTLE_MS = 5 * SECOND_MS

/** What the waiting room reaches outside itself. */
export interface Room {
  /** Asks for the wake of `hostname`'s server, for a join that `said` who it is. */
  wakeOnce: (hostname: string, said: WakeClaim) => Promise<WakeResult>
  /** Every route the edge holds now. */
  routes: () => EdgeRoutes['routes']
  visits: Visits
  timeouts: Timeouts
}

/** Holds `join` until its server is up, then lets it in; or turns it away, saying why. */
export async function hold(room: Room, client: Socket, join: Join, header: Uint8Array | null): Promise<void> {
  const held = new Held(join)
  if (held.refused) return void client.destroy()
  const ended = holdBegun()
  const hostname = hostnameOf(join)
  const route = () => room.routes().find((r) => r.hostname === hostname)
  // One line per held join, as it ends (`join-trace.ts`), and its visit (`visits.ts`).
  const trace = new JoinTrace(hostname)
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
  const said = { name: await nameOf(client, held), address: sourceOf(header) ?? undefined }
  trace.named(said.name)
  trace.mark('wakeAsked')
  visit.seen({ wakeAskedAt: new Date().toISOString() })
  const asking = {
    ask: () => room.wakeOnce(hostname, said),
    gone: () => client.destroyed,
    now: Date.now,
    sleep: Bun.sleep,
  }
  // A client from before 1.13 can't be spoken to while it waits, so it waits only as long as it would.
  const wait = join.protocol >= LOGIN_QUERIES ? holdMs(HOLD_MS, route()?.wakeSeconds) : 0
  const { result, dialog } = await speakWhile({
    client,
    join,
    held,
    wait: wakeWhile(asking, Date.now() + wait),
    title: hostname,
    line: () => wakingLine.of(hostname, true, route()) ?? WAKING,
    misbehaved: () => client.destroy(),
  })
  const out = dialog === null ? passedOn(room, client, held, header) : sentBack(client, dialog, join)
  if (result?.outcome === 'ready') trace.mark('up')
  visit.seen({
    ...(result !== null && 'wakeOperationId' in result ? { wakeOperationId: result.wakeOperationId } : {}),
    ...(result?.outcome === 'ready' ? { readyAt: new Date().toISOString() } : {}),
  })
  if (result?.outcome === 'ready' && (await out.listens())) {
    out.letIn(result)
    trace.mark('forwarded')
    trace.ended(out.said)
    ended('let_in')
    return visit.ended(out.left)
  }
  const gone = client.destroyed
  if (!gone) trace.ended(`turned away: ${whyNot(result)}`)
  ended(gone ? 'gave_up' : 'turned_away', gone ? undefined : whyNot(result))
  visit.ended(gone ? 'gave_up_waiting' : `refused:${whyNot(result)}`)
  if (!gone) await out.turnAway(refusal(result, route()))
}

/** How a held join leaves the waiting room, by where its client is: in its login, or in the dialog. */
interface WayOut {
  /** Waits until the client can be let in: whether it can. */
  listens: () => Promise<boolean>
  letIn: (up: Extract<WakeResult, { outcome: 'ready' }>) => void
  /** Ends the join with `words` on the player's screen. */
  turnAway: (words: string) => Promise<void> | void
  /** What the join's line in the log says of one let in, and why its visit ended, where it did. */
  said: string
  left: string | null
}

/** A client still in its login: connected to its server as if it had just dialled it. */
function passedOn(room: Room, client: Socket, held: Held, header: Uint8Array | null): WayOut {
  return {
    listens: () => settle(client, held),
    letIn: ({ destination, proxyProtocol }) => {
      client.removeAllListeners('data')
      pipe(client, destination, forServer(proxyProtocol === true, header, held.replay()), room.timeouts)
    },
    turnAway: (words) => void client.end(turnAway(words)),
    said: 'let in',
    left: null,
  }
}

/**
 * A client in the dialog: sent to join the address it dialled again. It closes this connection
 * itself as it goes; one that doesn't is closed. Until it has acknowledged its login it can be told
 * nothing, so one that never does is closed too.
 */
function sentBack(client: Socket, dialog: DialogHold, join: Join): WayOut {
  const listens = () => until(() => dialog.configuring, client)
  return {
    listens,
    letIn: () => {
      client.write(dialog.transfer(transferAddress(hostnameOf(join)), portOf(join.bytes) ?? GAME_PORT))
      const closing = setTimeout(() => client.destroy(), SETTLE_MS)
      client.once('close', () => clearTimeout(closing))
    },
    turnAway: async (words) => {
      if (await listens()) client.end(dialog.turnAway(words))
      else client.destroy()
    },
    said: 'sent back to join',
    left: 'transferred',
  }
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
const settle = (client: Socket, held: Held): Promise<boolean> => until(() => held.settled, client)

/** Waits a moment for `client` to have done what `done` says; whether it has, and is still there. */
async function until(done: () => boolean, client: Socket): Promise<boolean> {
  const deadline = Date.now() + SETTLE_MS
  while (!done() && !client.destroyed && Date.now() < deadline) await Bun.sleep(50)
  return done() && !client.destroyed
}
