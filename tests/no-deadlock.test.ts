// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Ben Richardson
//
// no-deadlock.test.ts — live-P2P contract gate #5: nobody may hold the room.
//
// THE ENGINE HALF. A peer that never votes must not hold the lobby: quorum arms a countdown, the
// countdown is VISIBLE (`startsInMs`), and when it expires the night starts without the straggler. A
// silent wait and a hang look identical from the sofa, which is why the countdown being non-null is
// part of the contract rather than a nicety.
//
// THE SPARKLIGHT HALF. This game has no clock and no score to run down. A night that stops moving
// stops for good, and in a co-op there is nobody who benefits from the stall to notice it — the
// board stays correct, nothing errors, and it is simply nobody's turn, for ever. Every way the wire
// can produce that is guarded here:
//
//   A GUEST WITH NO VIEW must ask (`need`) rather than paint an empty table, and the dealer must
//   answer one. Both directions, because either alone is a peer waiting on a message that is never
//   coming.
//
//   A GUEST THAT CANNOT REPLAY the dealer's log must ask a BOUNDED number of times and then say so.
//   An unbounded ask is a `need`/`sync` storm that runs for the rest of the night, and a peer showing
//   a board that is quietly several plies wrong is worse than one that admits it is lost.
//
//   A SEAT THAT IS MERELY SLOW is not a seat that has gone. The crew takes exactly ONE turn for it
//   and hands the seat straight back — a crewmate who answered the door has not left the game.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRounds, type RoundInfo, type Rounds } from '@ben-gy/game-engine/rematch';
import { Bus, Room } from './helpers/bus';
import { DEFAULT_TIER, tierOf } from '../src/bot';
import { MODES } from '../src/modes';
import { defaultSetup, legalActions, packRaise } from '../src/game';
import { MAX_LOG, STALL_MS, type Wire } from '../src/session';

// ════════════════════════════════════════════════════════════════════════════════════════════════
// THE ENGINE HALF — a straggler must not hold the room.
// ════════════════════════════════════════════════════════════════════════════════════════════════

const GRACE_MS = 8000;

interface Peer {
  id: string;
  rounds: Rounds;
  got: RoundInfo[];
}

let bus: Bus;

function seat(id: string): Peer {
  const net = bus.join(id);
  const peer: Peer = { id, rounds: null as unknown as Rounds, got: [] };
  peer.rounds = createRounds({
    net,
    playerName: id.toUpperCase(),
    minPlayers: 2,
    graceMs: GRACE_MS,
    roundOpts: () => ({ mode: 'vigil' }),
    onRound: (info) => peer.got.push(info),
  });
  return peer;
}

function tick(ms: number): void {
  for (let t = 0; t < ms; t += 250) {
    vi.advanceTimersByTime(250);
    bus.flush();
  }
}

function lobby(): [Peer, Peer, Peer] {
  const a = seat('a');
  const b = seat('b');
  const c = seat('c');
  bus.flush();
  tick(5000);
  return [a, b, c];
}

describe('a straggler cannot hold the room', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    bus = new Bus();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('quorum arms a countdown that is VISIBLE while it runs', () => {
    const [a, b] = lobby();
    expect(a.rounds.state().startsInMs, 'a countdown before quorum would be a lie').toBeNull();

    a.rounds.vote();
    b.rounds.vote();
    bus.flush();

    const first = a.rounds.state().startsInMs;
    expect(first, 'a silent wait is indistinguishable from a hang').not.toBeNull();
    expect(first!, 'the countdown must have time left on it').toBeGreaterThan(0);
    expect(first!, 'the countdown must not exceed the grace window').toBeLessThanOrEqual(GRACE_MS);

    tick(2000);
    const later = a.rounds.state().startsInMs;
    expect(later, 'the countdown is not counting down').toBeLessThan(first!);
    expect(later!, 'the countdown expired two seconds into an eight-second grace').toBeGreaterThan(0);
  });

  it('the night starts WITHOUT the straggler when the countdown expires', () => {
    const [a, b, c] = lobby();
    a.rounds.vote();
    b.rounds.vote();
    bus.flush();
    expect(a.got, 'quorum alone must not start the night — the third peer gets its grace').toHaveLength(0);

    tick(GRACE_MS + 2000);

    expect(a.got, 'the room deadlocked on a peer that never tapped').toHaveLength(1);
    expect(b.got, 'the second voter was left behind by the start it asked for').toHaveLength(1);
    expect(a.got[0].players.map((p) => p.id), 'the crew must be exactly the peers that voted').toEqual(['a', 'b']);
    expect(c.got, 'the straggler must still be told, so it can watch rather than stare at a lobby').toHaveLength(1);
    expect(c.got[0].seated, 'a peer that never voted must not be dealt in').toBe(false);
    expect(a.rounds.state().startsInMs, 'the countdown must clear once it has fired').toBeNull();
  });

  it('the spectator can queue for the NEXT night rather than being stuck forever', () => {
    const [a, b, c] = lobby();
    a.rounds.vote();
    b.rounds.vote();
    bus.flush();
    tick(GRACE_MS + 2000);
    expect(c.got[0].seated).toBe(false);

    c.rounds.vote();
    bus.flush();
    expect(c.rounds.state().voted, 'a spectator that cannot register a vote is stuck for good').toBe(true);

    a.rounds.finish();
    b.rounds.finish();
    tick(5000);
    a.rounds.vote();
    b.rounds.vote();
    bus.flush();
    tick(GRACE_MS + 2000);

    expect(a.got, 'the second night never started').toHaveLength(2);
    expect(a.got[1].players.map((p) => p.id), 'the spectator was not seated for the night it voted for').toEqual([
      'a',
      'b',
      'c',
    ]);
    expect(c.got[1].seated).toBe(true);
  });
});

describe('unanimity is not made to wait', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    bus = new Bus();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('everyone voting starts the night immediately, with no countdown', () => {
    const [a, b, c] = lobby();
    a.rounds.vote();
    b.rounds.vote();
    c.rounds.vote();
    bus.flush();

    expect(a.got, 'a full room was made to sit through a grace period it did not need').toHaveLength(1);
    expect(a.rounds.state().startsInMs, 'no countdown should ever have been armed').toBeNull();
    expect(a.got[0].players, 'a unanimous start must seat everybody').toHaveLength(3);
  });
});

describe('losing quorum cancels the countdown', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    bus = new Bus();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('a peer backing out stops the clock, and no night starts', () => {
    const [a, b] = lobby();
    a.rounds.vote();
    b.rounds.vote();
    bus.flush();
    expect(a.rounds.state().startsInMs).not.toBeNull();

    tick(2000);
    b.rounds.unvote();
    bus.flush();
    tick(500);

    expect(a.rounds.state().startsInMs, 'the countdown kept running after quorum was lost').toBeNull();
    tick(GRACE_MS + 2000);
    expect(a.got, 'a night started for a crew of one').toHaveLength(0);
    expect(a.rounds.state().votes.map((v) => v.id), 'the withdrawn vote is still counted').toEqual(['a']);
  });

  it('re-reaching quorum arms a FRESH countdown, not a resumed one', () => {
    const [a, b] = lobby();
    a.rounds.vote();
    b.rounds.vote();
    bus.flush();
    tick(4000);
    b.rounds.unvote();
    bus.flush();
    tick(500);
    expect(a.rounds.state().startsInMs).toBeNull();

    b.rounds.vote();
    bus.flush();

    const restarted = a.rounds.state().startsInMs;
    expect(restarted, 'quorum was reached again and nothing was armed').not.toBeNull();
    expect(restarted!, 'the countdown resumed mid-flight instead of restarting').toBeGreaterThan(GRACE_MS - 1000);
  });
});

// ════════════════════════════════════════════════════════════════════════════════════════════════
// THE SPARKLIGHT HALF — a peer waiting on a message that never came.
// ════════════════════════════════════════════════════════════════════════════════════════════════

const IDS = ['h', 'p1', 'p2'];
/** first = seed % players, so an odd seed opens on seat 1 — a seat the host does not occupy. */
const SEED = 20_260_807;

let room: Room;

function openRoom(o: { players?: number; seed?: number; botDelayMs?: number } = {}): Room {
  const players = o.players ?? 2;
  const r = new Room();
  const ids = IDS.slice(0, players);
  ids.forEach((id, i) => {
    r.spawn(id, {
      mode: MODES.vigil,
      round: 1,
      players,
      mySeat: i,
      bots: new Set<number>(),
      tier: tierOf(DEFAULT_TIER),
      isHost: i === 0,
      names: ids.map((x) => x.toUpperCase()),
      peerOfSeat: [...ids],
      seed: o.seed ?? SEED,
      botDelayMs: o.botDelayMs ?? 1,
    });
  });
  r.pump();
  return r;
}

const kinds = (r: Room, t: Wire['t']): Wire[] => r.msgs(t).map((e) => e.m);

describe('a peer waiting on a message that never came', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    room?.destroyAll();
    vi.useRealTimers();
  });

  it('a guest with no view ASKS for one instead of sitting on an empty table', () => {
    room = new Room();
    const guest = room.spawn('p1', {
      mode: MODES.vigil,
      round: 1,
      players: 2,
      mySeat: 1,
      bots: new Set<number>(),
      tier: tierOf(DEFAULT_TIER),
      isHost: false,
      names: ['H', 'P1'],
      peerOfSeat: ['h', 'p1'],
      seed: SEED,
    });

    expect(guest.g, 'a guest cannot invent a deal — it has been sent nothing').toBeNull();
    const asks = room.msgs('need');
    expect(asks, 'a guest that says nothing waits forever, and looks exactly like a hang').toHaveLength(1);
    expect(asks[0].to, 'the ask must reach whoever is dealing, so it goes to the room').toBeUndefined();
  });

  it('the dealer answers a `need` with that peer’s OWN view, unicast', () => {
    room = openRoom({ players: 2 });
    const host = room.get('h');
    expect(host.g, 'the dealer deals the moment it exists').not.toBeNull();
    room.sent.length = 0;

    host.receive({ t: 'need', r: 1 }, 'p1');

    const syncs = room.msgs('sync');
    expect(syncs, 'the dealer ignored a peer asking to be dealt in').toHaveLength(1);
    expect(syncs[0].to, 'a view is the one private message in the game and must be unicast').toBe('p1');
    const sync = syncs[0].m as Extract<Wire, { t: 'sync' }>;
    expect(sync.seat, 'the dealer answered with the wrong seat').toBe(1);
    expect(
      sync.seen.filter((_, p) => host.g!.hands[1].includes(p)).every((c) => c === 0),
      'the answer carried the asking peer its own cards',
    ).toBe(true);
  });

  it('the heartbeat re-sends everything, so a LOST `need` still recovers', () => {
    room = openRoom({ players: 3 });
    room.sent.length = 0;

    room.get('h').beat();

    expect(kinds(room, 'sync'), 'the heartbeat must re-push a view to every seat but the dealer’s own').toHaveLength(2);
  });

  it('a guest whose replay fails asks a BOUNDED number of times, then says it is lost', () => {
    room = openRoom({ players: 2 });
    const guest = room.get('p1');
    room.sent.length = 0;

    // A log the guest cannot replay: a raise from the seat whose turn it is not. Whatever the cause —
    // a stale build, a dealer that rebuilt from different cards — the guest must not paint half of it.
    const first = defaultSetup(MODES.vigil, 2, SEED).first;
    const bogus = [packRaise((first + 1) % 2, 0)];
    const before = guest.g!.log.length;
    for (let i = 0; i < 6; i++) {
      guest.receive({ t: 'sync', r: 1, e: 0, seat: 1, seen: guest.g!.seen.slice(), log: bogus, away: [] }, 'h');
    }

    const asks = room.msgs('need').length;
    expect(asks, 'a peer that asks forever is a `need`/`sync` storm for the rest of the night').toBeLessThanOrEqual(3);
    expect(asks, 'a peer that never asks has silently given up on a message it could still be sent').toBeGreaterThan(0);
    expect(guest.mismatch, 'a peer that cannot replay must say so rather than render a board that is wrong').toBe(true);
    expect(guest.g!.log.length, 'a failed replay must leave nothing half-applied').toBe(before);
    expect(guest.submit(0), 'a lost peer must not be able to propose moves into a history it disagrees with').toBe(
      false,
    );
  });

  it('a log longer than any real night is dropped rather than replayed', () => {
    room = openRoom({ players: 2 });
    const guest = room.get('p1');
    room.sent.length = 0;
    const huge = Array.from({ length: MAX_LOG + 1 }, () => packRaise(0, 0));

    guest.receive({ t: 'sync', r: 1, e: 0, seat: 1, seen: guest.g!.seen.slice(), log: huge, away: [] }, 'h');

    expect(guest.mismatch, 'a malformed log is not a disagreement — it is noise, and must cost nothing').toBe(false);
    expect(room.msgs('need'), 'a malformed log must not start an ask loop either').toHaveLength(0);
  });

  it('a SHORTER log at the same epoch never rolls the table backwards', () => {
    room = openRoom({ players: 2 });
    const host = room.get('h');
    const guest = room.get('p1');
    // Play one real ply from whichever seat opens, so there is a history to roll back.
    const opener = host.g!.turn;
    if (opener === 0) host.submit(packRaise(0, 0));
    else guest.submit(packRaise(1, 0));
    room.pump();
    expect(guest.g!.log, 'the guest never adopted the dealer’s history').toHaveLength(1);
    room.sent.length = 0;

    guest.receive({ t: 'sync', r: 1, e: 0, seat: 1, seen: guest.g!.seen.slice(), log: [], away: [] }, 'h');

    expect(guest.g!.log, 'a stale broadcast rewound a night that had already moved on').toHaveLength(1);
    expect(room.msgs('need'), 'a stale broadcast is not a disagreement worth asking about').toHaveLength(0);
  });
});

describe('a seat that is merely SLOW is not a seat that has gone', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    room?.destroyAll();
    vi.useRealTimers();
  });

  it('the crew takes exactly ONE turn for it, and hands the seat straight back', () => {
    room = openRoom({ players: 2 });
    const host = room.get('h');
    const guest = room.get('p1');
    expect(host.g!.turn, 'this fixture needs the night to open on the seat the dealer does NOT hold').toBe(1);

    // The crewmate is demonstrably there — it heartbeats — it is just not tapping anything.
    for (let t = 0; t < STALL_MS + 5000; t += 1000) {
      guest.beat();
      room.advance(1000);
      host.tick();
      room.pump();
    }

    expect(host.g!.log, 'the night stalled on a seat that never moved — nobody’s turn, for ever').toHaveLength(1);
    expect(host.g!.turn, 'the covered seat must hand straight back rather than being played out').toBe(0);
    expect(host.away.has(1), 'a crewmate who is present and heartbeating has not left the game').toBe(false);

    // The dealer takes its own turn, so the slow seat is on move again. The crew must NOT still be
    // holding it: one turn was borrowed, not the seat.
    host.submit(legalActions(host.g!, 0)[0]);
    room.pump();
    expect(host.g!.turn).toBe(1);
    for (let t = 0; t < 10_000; t += 1000) {
      guest.beat();
      room.advance(1000);
      host.tick();
      room.pump();
    }
    expect(host.g!.log, 'the crew kept playing a seat it had already handed back').toHaveLength(2);
  });
});
