// SPDX-FileCopyrightText: 2026 The Cubepals Authors
//
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A join held long enough to be told how long: its login is finished, it hears the waking line in a
 * dialog, and it is sent back to the address it dialled once the server is up; or hears why not, on
 * the screen a configuring client reads. One whose server resumes at once goes on as it came.
 *
 * Runs the agent itself against a stand-in control plane, whose wake is over when the test says, a
 * stand-in game server, and a client that speaks 26.3's login by its own packet ids. The packets
 * themselves are `dialog-hold.test.ts`'s, and the reconnect's handshake is `forwarding.test.ts`'s.
 */

import { afterAll, expect, test } from 'bun:test'
import { type AddressInfo, connect, createServer, type Server, type Socket } from 'node:net'
import { join } from 'node:path'
import type { WakeResult } from '@blockly/contracts/edge'
import { stays, until } from '@blockly/contracts/waits'
import nbt from 'prismarine-nbt'
import { packetsFor } from './hold-packet-ids.ts'
import { packet, readVarInt, string, varInt } from './notice.ts'
import { ROUTER_BIN } from './router-under-test.ts'

const AGENT = join(import.meta.dir, 'agent.ts')
const ADDRESS = 'castle.play.example'
const PROTOCOL = 777
const PORT = [0x63, 0xdd]
const known = packetsFor(PROTOCOL)
if (known === null) throw new Error('26.3 has no packet ids')
const ids = known

/** What the tests opened, closed once all are done: they run side by side, each waiting on its own hold. */
const closing: (() => unknown)[] = []
afterAll(async () => {
  for (const close of closing.reverse()) await close()
})

const listening = async (server: Server): Promise<number> => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(null)))
  return (server.address() as AddressInfo).port
}

/** A port nothing listens on just now. */
async function freePort(): Promise<number> {
  const server = createServer()
  const port = await listening(server)
  await new Promise((resolve) => server.close(resolve))
  return port
}

/** The agent, in front of a server that sleeps until `answer` is given; and what reaches that server. */
async function edge(route: { wakeSeconds?: number } = {}, routerBin = 'true') {
  const reached: Buffer[] = []
  const game = createServer((socket) => {
    socket.on('data', (chunk) => reached.push(chunk))
    socket.on('error', () => {})
  })
  const destination = `127.0.0.1:${await listening(game)}`
  let answer: (result: WakeResult) => void = () => {}
  const answered = new Promise<WakeResult>((resolve) => {
    answer = resolve
  })
  const control = Bun.serve({
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname
      if (path.endsWith('/routes'))
        return Response.json({
          routes: [{ hostname: ADDRESS, destination: '0.0.0.0:0', state: 'asleep', waking: true, ...route }],
        })
      return path.endsWith('/wake') ? Response.json(await answered) : new Response(null, { status: 404 })
    },
  })
  const [sleeping, waiting, agentPort, notice, minecraft, router, routerApi] = await Promise.all(
    Array.from({ length: 7 }, freePort),
  )
  const agent = Bun.spawn(['bun', AGENT], {
    env: {
      ...process.env,
      CONTROL_URL: `http://127.0.0.1:${control.port}`,
      EDGE_TOKEN: 'edge',
      EDGE_ID: 'test-edge',
      SLEEPING_PORT: String(sleeping),
      WAITING_PORT: String(waiting),
      AGENT_PORT: String(agentPort),
      NOTICE_PORT: String(notice),
      MINECRAFT_PORT: String(minecraft),
      ROUTER_PORT: String(router),
      ROUTER_API_PORT: String(routerApi),
      // Without an mc-router (`true`), the sleeping notice listens before the agent waits on it.
      ROUTER_BIN: routerBin,
    },
    stdout: 'ignore',
    stderr: 'ignore',
  })
  closing.push(
    () => game.close(),
    () => control.stop(true),
    () => {
      agent.kill('SIGKILL')
      return agent.exited
    },
  )
  return {
    port: sleeping ?? 0,
    reached: () => Buffer.concat(reached),
    up: () => answer({ outcome: 'ready', destination }),
    refuse: () => answer({ outcome: 'denied', reason: 'paused' }),
  }
}

type Packet = { id: number; body: Uint8Array }

/** The packets that arrived whole in `bytes`. */
function packetsIn(bytes: Uint8Array): Packet[] {
  const packets: Packet[] = []
  let offset = 0
  for (;;) {
    const length = readVarInt(bytes, offset)
    if (length === null || length.next + length.value > bytes.length) return packets
    const id = readVarInt(bytes, length.next)
    if (id === null) return packets
    packets.push({ id: id.value, body: bytes.subarray(id.next, length.next + length.value) })
    offset = length.next + length.value
  }
}

/** Connects to `port` once something listens there, and logs in as 26.3 does. */
async function joins(port: number) {
  const reach = () =>
    new Promise<Socket | null>((resolve) => {
      const s = connect(port, '127.0.0.1')
      s.once('connect', () => resolve(s))
      s.once('error', () => resolve(null))
    })
  let client: Socket | null = null
  await until('the sleeping notice to listen', async () => {
    client = await reach()
    return client !== null
  })
  const socket = client as unknown as Socket
  closing.push(() => socket.destroy())
  let received = Buffer.alloc(0)
  socket.on('data', (chunk) => {
    received = Buffer.concat([received, chunk])
  })
  const sent = Buffer.concat([
    packet(0, [...varInt(PROTOCOL), ...string(ADDRESS), ...PORT, 2]),
    packet(0, [...string('Alex'), ...new Array(16).fill(7)]),
  ])
  socket.write(sent)
  const heard = () => packetsIn(received)
  return {
    socket,
    sent,
    heard,
    /** Waits for the login to be finished, and acknowledges it, as the client does. */
    async configures() {
      await until('the login to be finished', () => heard().some((p) => p.id === ids.login.finished))
      socket.write(packet(ids.login.acknowledged, []))
    },
    /** What each dialog shown so far says, under its title. */
    dialogs: () =>
      heard()
        .slice(1)
        .filter((p) => p.id === ids.configuration.showDialog)
        .map((p) => {
          const { data } = nbt.protos.big.parsePacketBuffer('anonymousNbt', Buffer.from(p.body))
          const { title, body } = nbt.simplify(data) as { title: string; body: { contents: string }[] }
          return `${title}: ${body[0]?.contents}`
        }),
  }
}

// The agent takes its routes, and so the time, only once its mc-router answers.
test.skipIf(!ROUTER_BIN)(
  'a join to a booting server hears how long its wake takes',
  async () => {
    const { port } = await edge({ wakeSeconds: 60 }, ROUTER_BIN)
    const client = await joins(port)
    await client.configures()
    await until('the time', () => client.dialogs().some((line) => line.includes('seconds')), {
      seen: () => client.dialogs().join(' | '),
    })
    expect(client.dialogs()[0]).toMatch(/^castle\.play\.example: Waking your world · about (60|55) seconds$/)
  },
  30_000,
)

test.concurrent('once its server is up, a join in the dialog is sent back to the address it dialled', async () => {
  const { port, up, reached } = await edge()
  const client = await joins(port)
  await client.configures()
  await until('the dialog', () => client.dialogs().length > 0)
  up()
  const transfer = () => client.heard().find((p) => p.id === ids.configuration.transfer)
  await until('the transfer', () => transfer() !== undefined)
  // Written in capitals, by which the front door knows it for the edge's own.
  expect(Array.from(transfer()?.body ?? [])).toEqual([...string(ADDRESS.toUpperCase()), ...varInt(25565)])
  // The login the edge finished is nobody's word: nothing of it reaches the server.
  expect(reached().length).toBe(0)
}, 30_000)

test.concurrent('a join in the dialog that can’t go on hears why', async () => {
  const { port, refuse } = await edge()
  const client = await joins(port)
  await client.configures()
  await until('the dialog', () => client.dialogs().length > 0)
  expect(client.dialogs()).toEqual(['castle.play.example: Waking your world'])
  const closed = new Promise((resolve) => client.socket.once('close', resolve))
  refuse()
  await closed
  const last = client.heard().at(-1)
  expect(last?.id).toBe(ids.configuration.disconnect)
  expect(Buffer.from(last?.body ?? []).toString()).toContain(
    'Cubepals isn’t starting servers right now · try again soon',
  )
}, 30_000)

test.concurrent('a client that never acknowledges its login is told nothing it can’t read, and let go', async () => {
  const { port, up } = await edge()
  const client = await joins(port)
  await until('the login to be finished', () => client.heard().some((p) => p.id === ids.login.finished))
  const closed = new Promise((resolve) => client.socket.once('close', resolve))
  up()
  await closed
  expect(client.heard().map((p) => p.id)).toEqual([ids.login.finished])
}, 30_000)

test.concurrent('a join to a server that resumes at once goes on as it came, with no dialog', async () => {
  const { port, up, reached } = await edge()
  up()
  const client = await joins(port)
  await until('the login to reach the server', () => reached().length >= client.sent.length)
  expect(reached().equals(client.sent)).toBe(true)
  await stays('the client hears nothing from the edge', () => client.heard().length === 0, 500)
}, 30_000)
