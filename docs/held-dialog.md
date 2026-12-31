# A held join, told how long

How the edge tells a player waiting on a booting server how long is left, and why it works the
way it does. The wake itself is [waking.md](waking.md); the edge's side of a join is §12 of
[architecture.md](architecture.md).

## Before

A join to a sleeping server waits in the edge's waiting room while the server wakes
(`apps/edge/hold.ts`). The client is in Minecraft's login state, and every 10 s it gets a login
query, which it answers, so it doesn't give up on a silent server. The login state can show no
words, so the player sees only "Logging in…": nothing says the world is waking, or for how long.
A resume is over in about 2 s and nobody notices. A boot takes 35 s or more, and production's
held joins from Oct 28 to 31 show players cancelling after 1 to 41 s.

## The hold, from here

1. **A few seconds as before.** The join is held in the login state, with its queries. A wake
   that is done in 4 s (`DIALOG_AFTER_MS`, `apps/edge/held-words.ts`) was a resume, and the join
   goes on to the server as it always has: no reconnect, nothing new to see.
2. **Then a dialog, for a client that takes one.** Past 4 s, a client from 1.21.6 on has its
   login finished by the edge: Login Success with the name and uuid the client sent, with no
   encryption and no account check, as an offline server does. The client acknowledges it and
   enters configuration, the state a server uses before the world loads. There the edge shows a
   notice dialog (Show Dialog, 1.21.6+) titled with the address the player dialled, saying the
   waking line from `waking-line.ts`: "Waking your world · about N seconds", counting down from the
   time its route carries, or only "Waking your world" without one; "Restoring your world" for a
   world coming back from rest. The edge looks at the
   line every second and shows the dialog again when its words change; between, a
   configuration keep-alive every 10 s keeps the client waiting. Escape closes the dialog, back
   to the joining screen, whose Cancel leaves.
3. **A transfer once the server is up.** The client is sent a Transfer (1.20.5+) to the address
   and port it dialled, as its handshake gave them, the address in capitals (below). It connects
   again, and joins the server with a whole login of the server's own, online mode and account
   check included.
4. **Turned away in the words of the state.** A join that can't go on hears why, as today, by a
   configuration Disconnect with the same words. One whose server isn't up yet is held for three
   minutes (`WAKE_HOLD_MS`), or half as long again as its wake takes where that is longer
   (`holdMs`), so a large world's restore isn't given up on as it ends.

Every other client keeps today's hold: one before 1.21.6, one whose protocol no report covers
yet (below), a Forge client (its marker after the hostname) and a Bedrock player through Geyser
(Floodgate's data after the hostname, `dialogFor` in `apps/edge/dialog-hold.ts`).

## Packet ids, from the game itself

Packet ids differ by version, and AGENTS.md has them taken from a maintained source. They are
taken from each release's own server: `java -DbundlerMainClass=net.minecraft.data.Main -jar
server.jar --reports` writes `reports/packets.json`, the id of every packet in every state.
`bun scripts/hold-packets.ts bump` runs the newest release of each protocol from 1.21.6 on, from
the jar Mojang's manifest names and by its SHA-1, and writes the ids the hold uses to
`apps/edge/hold-packets.json` with the jar each came from; `check` holds the copy to the manifest
and to the edge's protocol table. A protocol with no entry keeps the login hold.

They do move. 26.3 put a packet (`post_effects`) before Show Dialog and Transfer, so its Show
Dialog is 19 where 1.21.6 to 26.2 have 18, and its Transfer 12 where they have 11.
minecraft-data, which `scripts/protocols.ts` copies the protocol numbers from, has no packet data
past 26.1, so it can't be the source for the releases most players run.

## Packet layouts, from the game's own classes

Two packets the hold writes itself change shape between releases, and a report gives ids, not
shapes. A client that reads past the end of one drops the connection with a decoder error.

| Protocol | Login Finished | Transfer |
|---|---|---|
| 771 to 775 (1.21.6 to 26.1.2) | profile: uuid, name, properties (none) | host, port |
| 776, 777 (26.2, 26.3) | profile, then a session uuid | host, port |
| 26.4 | profile, session uuid, then an options byte | host, port, then query properties |

The session uuid is only for the client's telemetry, so the hold sends a random one. The options
byte (`ConnectionOptionsPacket`: 1 encryption, 2 compression) is 0: the client then turns on
neither and acknowledges the login at once, with no `apply_options` exchange
(`ClientHandshakePacketListenerImpl.applyConnectionOptions`). The transfer's properties are
none; its host is the hostname as routes name it, without the query a 26.4 client may have put in
its handshake.

`bump` reads both layouts from each release's jar with `javap` (`scripts/hold-layouts.ts`): the
codecs the packet's `static {}` builds it from, or the writes of its own `write`, through Mojang's
mappings for the releases before 26.1, whose jars are obfuscated. Each layout is kept beside the
release's ids in `hold-packets.json`. A release written in a way the edge can't write stops the
bump with how it is written, so its clients are never sent a packet they can't read; teach
`dialog-hold.ts` and `hold-layouts.ts` the layout, then bump again. An entry with no layout the
edge knows keeps the login hold.

A new release is a bump of `scripts/protocols.ts`, then of this. The report needs the Java the
release runs on (25 for 26.x: `JAVA=/path/to/java bun scripts/hold-packets.ts bump`).

## Transfers, without changing any server

A server refuses a transfer unless its `server.properties` says `accepts-transfers=true`. Setting
it for every server was the first plan. It isn't needed, and it costs:

- **Every spec changes**, so every running server nobody is on is restarted by drift, a few at a
  time, and every sleeping one boots on its next wake instead of resuming from memory.
- **The edge can't know which run took it.** A resume runs on the spec it slept with, and on
  Cubepals' own machines a change only a start reads waits for the next boot (`deferred`,
  [waking.md](waking.md#on-the-fleet)). A transfer to a server that resumed without it is refused
  with Minecraft's own "transfers disabled", so the control plane would have to tell the edge, per
  run, whether its server takes transfers.
- **Servers from before 1.20.5 don't know transfers at all**, though newer clients join them
  through their Via plugins.

Instead, the edge's front door makes the edge's own transfers plain joins (`asPlainJoin`,
`apps/edge/forwarding.ts`): it rewrites the handshake's intent from 3 to 2, as it already takes
forwarded identity out of every public handshake. The server sees a player joining the address
they chose, and logs them in as it would anyone. A transfer any other server sends goes on as it
came, and the server refuses it unless it accepts transfers.

The front door knows its own by the address, which the waiting room writes in capitals
(`transferAddress`). A name in capitals is the same name to DNS and to a hosts file, and the game
sends it back as it was given, so this holds on whichever edge machine the reconnect lands and
whatever address the player comes back from. A root dot at its end would say as much, but the real
26.3 client answers "Unknown host" to one that only a hosts file names.

Another server could write its transfers in capitals too, and they would be plain joins. Who can
reach a server doesn't change by that: anyone who knows the address could already join it, and the
whitelist, bans and the account check all apply to a transferred join as to any other.

## Security

- The edge never authenticates during the hold. It finishes a login nobody checked, and the
  only thing it does with the claimed name and uuid is send them back to the same client. It
  hands nothing to a server.
- The server does its own whole login after the transfer, online mode included. A player who
  claimed a name that isn't theirs sees a dialog, then the server refuses them, as it would have.
- Nothing about the wake changes: what wakes a server, and who may, is the control plane's, as
  before.
- A configuring client that sends far more than a waiting one does (256 KiB) is cut off.

## Bedrock players

Geyser speaks Java to the edge, on the newest protocol, so it would qualify by number. It keeps
the login hold: its joins carry Floodgate's data after the hostname, which `dialogFor` turns
down. What Geyser would do with a Java dialog in configuration and a Java transfer isn't known
well enough to put Bedrock players through it: a transfer translated to Bedrock's own would
send the client to the Java address. Bedrock's hold is a change of its own, through Geyser's
forms, if it is wanted.

## What it costs a player

- A join that waits past 4 s reconnects once, after the server is up: a new connection and a
  whole login, about what a join to a running server takes. A join that would have waited 35 s
  saying nothing now waits 35 s and a moment, told how long.
- The dialog shows again when its words change, so one closed with Escape comes back within
  5 s, with the new count.

## In the agent

The agent (`apps/edge/agent.ts`) hands every join that waits to the waiting room, and each part of the
hold is a module of its own:

| Module | What it does |
|---|---|
| `waiting-room.ts` | Holds the join and asks for the wake; lets it in, by passing it on or by the transfer, or turns it away; records its visit |
| `held-words.ts` | Speaks to a held client until its wait is over: the queries, the switch, the dialog and its keep-alives |
| `dialog-hold.ts` | The dialog hold's packets: finishing the login, the dialog, keep-alive, transfer, disconnect; who gets one |
| `hold-packet-ids.ts`, `hold-packets.json` | The ids and layouts, by protocol, from each release's own report and jar |
| `nbt.ts` | The NBT the dialog and the disconnect are written in |
| `forwarding.ts` | The address the transfer names, and the front door's handshake, where it becomes a plain join |

A join sent back is two connections, and two records (`apps/edge/visits.ts`): the first ends
`transferred`, which is no player lost, and the second is the join.

## Proving it

With a vanilla Java client of the newest protocol the table covers, against a server that is down
until the join asks for it, through the agent and a real mc-router. The client:

- shows the dialog with its line within about 5 s of the join, and the line goes down;
- is transferred once the server is up, and is in the world by the server's own login, with
  nothing to click;
- from a sleep that resumes, is let in with no dialog and no transfer.

`apps/edge/held-dialog.test.ts` holds the agent to the same, with a client of its own that speaks
26.3's login. 26.3 was proven so with Mojang's own client and server, under Xvfb.
