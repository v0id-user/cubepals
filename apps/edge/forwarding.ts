// SPDX-FileCopyrightText: 2026 The Cubepals Authors
//
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Takes out of a Java handshake what a server would believe and only the edge may say. A hostname
 * may carry more after a NUL byte: Forge's marker, BungeeCord's forwarded address, uuid and
 * properties, and Floodgate's encrypted Bedrock identity. A server that reads them believes them,
 * and one Floodgate key is shared by every server (and readable by a server's own plugins), so only
 * the edge's own Geyser may send any: the front door runs every other connection's handshake
 * through here (`front.ts`).
 *
 * A transfer (intent 3) another server sent goes on as it came, so the server knows where the player
 * came from, and takes it only if it accepts transfers (`accepts-transfers`, which Minecraft leaves
 * off). The waiting room's own transfer, which brings a held player back once their server is up
 * (`waiting-room.ts`), goes on as the plain join it stands for (`asPlainJoin`). It is told by its
 * address, which the waiting room writes in capitals (`transferAddress`): the same name to DNS and
 * to a hosts file, which a root dot isn't, and one the game sends back as it was given, so whichever
 * edge the player comes back to can tell.
 *
 * Not for routing, which reads the hostname up to the NUL (`notice.ts`).
 */

import { readVarInt, withHostname } from './notice.ts'

/** The only thing after a NUL that is not forwarding: the marker a Forge client adds. */
const FORGE_MARKER = /^\0FML\d*\0$/

/**
 * `bytes` with the handshake's hostname cut at its first NUL, unless what follows is only Forge's
 * marker. Everything after the handshake packet is passed on as it came. Bytes that aren't a whole
 * handshake come back as they were.
 */
export function withoutForwarding(bytes: Uint8Array): Uint8Array {
  return withHostname(bytes, (host) => {
    const nul = host.indexOf('\0')
    return nul === -1 || FORGE_MARKER.test(host.slice(nul)) ? null : host.slice(0, nul)
  })
}

/** A handshake's intents, one byte each: to join, and to join sent by another server. */
const LOGIN = 2
const TRANSFER = 3

/** Where the waiting room sends a held player to join `hostname` again. */
export const transferAddress = (hostname: string): string => hostname.toUpperCase()

/**
 * `bytes` with a handshake that is the waiting room's own transfer made a plain join, to the address
 * as routes name it; every other handshake, and bytes that aren't a whole one, as they were.
 * Another server can write its transfers so, and gains nothing by it: a plain join to the address is
 * open to anyone already, and the server checks who they are as it does for any.
 */
export function asPlainJoin(bytes: Uint8Array): Uint8Array {
  const length = readVarInt(bytes, 0)
  // The intent is the handshake's last field, and small enough to be its last byte.
  const intentAt = length === null ? -1 : length.next + length.value - 1
  if (bytes[intentAt] !== TRANSFER) return bytes
  let own = false
  const joined = withHostname(bytes, (host) => {
    own = host !== '' && host === transferAddress(host) && host !== host.toLowerCase()
    return own ? host.toLowerCase() : null
  })
  if (!own) return bytes
  joined[intentAt] = LOGIN
  return joined
}
