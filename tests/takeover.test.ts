// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Ben Richardson
//
// takeover.test.ts — live-P2P contract gate #2, HOST TRANSFER. The most important file in this
// directory.
//
// WHY IT EXISTS. Sparklight is dealer-authoritative and the deck is genuinely secret, so the dealer
// is the only machine in the room that can adjudicate anything at all. When it walks out it takes
// the pile with it, and — uniquely in this game — it takes with it the ONE hand nobody else can see:
// the promoted peer's own. A previous game in this fleet shipped this gate broken and the symptom
// was not a crash. It was a board that never moved again. So "it did not throw" proves nothing here:
// every takeover case below has to reach an actual ending, driven by real, legal actions flowing
// through the new dealer.
//
// It is proven without a network. `Session` takes its whole transport as `deps.send`, so a handful
// of Sessions wired to a queue IS the mesh — see tests/helpers/bus.ts. What is under test is the
// PROTOCOL (claim / tell / reshuffle / replay), which has to be right before transport is
// interesting; net-lifecycle.test.ts and host-election.test.ts guard the transport and the election.
//
// The specific defects guarded, in the order the file asserts them:
//   - a guest that applies its own action locally: raising a card you cannot see is a branch on a
//     hidden value, so the dealer computes a plume growing and the guest computes a failure, and
//     from that ply on they are playing different games;
//   - a dealer that takes a peer's word for a seat that peer does not occupy;
//   - a promoted dealer that never learns its own hand, and one that never finishes rebuilding;
//   - a rebuild that lands on a different position than the dealer it inherited from;
//   - a rebuild that CHANGES A CARD SOMEBODY HAS ALREADY SEEN, which is the one thing this game is
//     not allowed to do, while still reshuffling the pile nobody has seen;
//   - a seat whose peer stopped answering and that nobody drives afterwards;
//   - a seat we have merely not heard from YET being written off as gone;
//   - a guest driving a bot from a view it cannot honestly build.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HIDDEN, buildDeck } from '../src/cards';
import { DEFAULT_TIER, decide, tierOf, viewFor } from '../src/bot';
import { MODES, suitsOf, type Mode } from '../src/modes';
import { actSeat, legal, legalActions, packRaise, type Game } from '../src/game';
import { CLAIM_MS, SILENT_MS, Session, deckSizeOf } from '../src/session';
import { Room } from './helpers/bus';

const TIER = tierOf(DEFAULT_TIER);

/**
 * THE DEALER'S SECRET, read straight off the object.
 *
 * Reaching into a private field is deliberate: the whole claim of the takeover is about what happens
 * to the undealt pile, and a test that could only see what the pile PRODUCES could not tell a
 * reshuffle from a rewrite of the cards people are already holding.
 */
const orderOf = (s: Session): number[] => (s as unknown as { order: number[] }).order;

const sorted = (xs: number[]): number[] => [...xs].sort((a, b) => a - b);

/** Everything two peers must agree on, exactly. `seen` is excluded: it differs by design. */
function position(g: Game): unknown {
  return {
    log: [...g.log],
    plumes: [...g.plumes],
    ash: [...g.ash],
    sparks: g.sparks,
    haze: g.haze,
    turn: g.turn,
    turnNo: g.turnNo,
    drawn: g.drawn,
    endsAfter: g.endsAfter,
    over: g.over,
    reason: g.reason,
    hands: g.hands.map((h) => [...h]),
    known: g.known.map((ks) => ks.map((k) => ({ ...k }))),
  };
}

interface Crew {
  room: Room;
  ids: string[];
  mode: Mode;
  at: (seat: number) => Session;
  /** The deck as the ORIGINAL dealer shuffled it. The answer key. */
  truth: number[];
}

/**
 * A room mid-night: seat 0 deals, everybody else is a guest that has asked for a view and been sent
 * one. Nobody drives a bot — a networked crew has no bots at all until somebody goes quiet.
 */
function openRoom(o: { modeId?: string; ids?: string[]; seed?: number } = {}): Crew {
  const ids = o.ids ?? ['a', 'b', 'c'];
  const mode = MODES[o.modeId ?? 'vigil'];
  const room = new Room();
  const seed = o.seed ?? 20_260_807;

  ids.forEach((id, seat) => {
    room.spawn(id, {
      mode,
      round: 1,
      players: ids.length,
      mySeat: seat,
      bots: new Set<number>(),
      tier: TIER,
      isHost: seat === 0,
      names: ids.map((x) => x.toUpperCase()),
      peerOfSeat: [...ids],
      seed,
      botDelayMs: 1,
    });
  });
  room.pump();

  const host = room.get(ids[0]);
  expect(host.g, 'the dealer never dealt').not.toBeNull();
  return { room, ids, mode, at: (seat) => room.get(ids[seat]), truth: [...orderOf(host)] };
}

/** The action the seat to move should take, computed on the only copy that can see every hand. */
function nextAction(dealer: Session, seat: number): number | null {
  const g = dealer.g;
  if (!g || g.over || g.turn !== seat) return null;
  let a: number;
  try {
    a = decide(viewFor(g, seat), seat, TIER).action;
  } catch {
    return null; // this peer cannot build an honest view — see the last section of this file
  }
  if (legal(g, a)) return a;
  return legalActions(g, seat)[0] ?? null;
}

/** Everybody still reachable says they are here, and the clock moves. Silence has to be earned. */
function idle(crew: Crew, ms: number): void {
  const { room, ids } = crew;
  for (let t = 0; t < ms; t += 1000) {
    for (const id of ids) if (room.isLive(id) && !room.isQuiet(id)) room.get(id).beat();
    room.pump();
    room.ticks(1000);
  }
}

/**
 * One action from whoever is to move, proposed by the peer that actually occupies that seat.
 *
 * Who that is comes from the DEALER's own `peerOfSeat`, because that is the list it adjudicates
 * against. A seat with nobody reachable behind it is the dealer's problem: there we advance the
 * clock instead and let the crew's bot pick the seat up, which is the whole of requirement 5.
 *
 * Returns false when the position did not move — a frozen board, the failure this file exists for.
 */
function step(crew: Crew, dealer: Session): boolean {
  const g = dealer.g;
  if (!g || g.over || dealer.rebuilding) return false;
  const before = g.log.length;
  const seat = g.turn;
  const id = dealer.peerOfSeat[seat];
  const owner = id && crew.room.isLive(id) && !crew.room.isQuiet(id) ? crew.room.get(id) : null;
  const act = nextAction(dealer, seat);

  if (owner && act !== null) {
    owner.submit(act);
    crew.room.pump();
  } else {
    idle(crew, 1500);
    if (dealer.g!.log.length === before) idle(crew, SILENT_MS + 2000);
  }
  return dealer.g!.log.length > before;
}

function play(crew: Crew, dealer: Session, plies: number): void {
  for (let i = 0; i < plies; i++) {
    expect(step(crew, dealer), `the night stalled after ${i} of ${plies} plies`).toBe(true);
  }
}

function driveToEnd(crew: Crew, dealer: Session, why: string): number {
  let taken = 0;
  for (let i = 0; i < 400 && !dealer.g!.over; i++) {
    if (!step(crew, dealer)) break;
    taken++;
  }
  expect(dealer.g!.over, why).toBe(true);
  return taken;
}

/** The realistic promotion, in the order net.ts fires it: onPeerLeave BEFORE onHostChange. */
function promote(crew: Crew, deadSeat: number, newDealerSeat: number): Session {
  const { room, ids } = crew;
  room.kill(ids[deadSeat]);
  for (const id of ids) {
    if (id === ids[deadSeat] || !room.isLive(id)) continue;
    room.get(id).peerLeft(ids[deadSeat]);
  }
  const promoted = crew.at(newDealerSeat);
  promoted.becomeHost();
  room.pump();
  return promoted;
}

let open: Crew[] = [];
const track = (c: Crew): Crew => {
  open.push(c);
  return c;
};

beforeEach(() => {
  vi.useFakeTimers();
  open = [];
});

afterEach(() => {
  for (const c of open) c.room.destroyAll();
  vi.useRealTimers();
});

// ── (1) before any promotion, only the dealer moves the game ──────────────────────────────────────

describe('a guest PROPOSES and waits', () => {
  it('submit() sends `act` and does not touch a single card of its own state', () => {
    const crew = track(openRoom());
    const dealer = crew.at(0);
    const guest = crew.at(1);

    while (dealer.g!.turn !== 1) expect(step(crew, dealer), 'the night never reached seat 1').toBe(true);

    const act = nextAction(dealer, 1)!;
    const guestBefore = position(guest.g!);
    const dealerLog = dealer.g!.log.length;
    const actsBefore = crew.room.msgs('act').length;

    expect(guest.submit(act), 'a guest must accept the tap and forward it').toBe(true);
    expect(crew.room.msgs('act').length, 'the guest kept the action to itself instead of proposing it').toBe(
      actsBefore + 1,
    );
    expect(
      position(guest.g!),
      'the guest applied its own action locally — raising a card it cannot see is a branch on a hidden value, and the two copies will disagree from here on',
    ).toEqual(guestBefore);
    expect(dealer.g!.log.length, 'the dealer must not have seen it yet').toBe(dealerLog);

    crew.room.pump();
    expect(dealer.g!.log.length, 'the dealer never adjudicated the proposal').toBe(dealerLog + 1);
    expect(guest.g!.log, 'the guest must adopt the action only once the dealer broadcasts it back').toEqual(
      dealer.g!.log,
    );
    expect(position(guest.g!), 'the guest ended up somewhere the dealer is not').toEqual(position(dealer.g!));
  });

  it('the dealer throws out a proposal for a seat the sender does not occupy', () => {
    // The seat is packed into the action's own bits, so a peer can name any seat it likes. Without
    // the one compare in Session.receive, any crewmate could raise everybody's cards — which in a
    // game whose entire content is that you cannot see your own hand is not so much a cheat as a
    // different and much worse game.
    const crew = track(openRoom());
    const dealer = crew.at(0);

    while (dealer.g!.turn === 1) expect(step(crew, dealer), 'the night stalled').toBe(true);
    const victim = dealer.g!.turn;
    expect(victim, 'this test needs a seat other than the impersonator to be on move').not.toBe(1);

    const act = nextAction(dealer, victim)!;
    const before = dealer.g!.log.length;

    dealer.receive({ t: 'act', r: 1, a: act }, crew.ids[1]);
    crew.room.pump();
    expect(dealer.g!.log.length, `the dealer played seat ${victim}'s card on the word of seat 1's peer`).toBe(before);

    // The same action from the peer that really holds the seat is accepted, so the check rejects the
    // impersonation rather than rejecting everything.
    dealer.receive({ t: 'act', r: 1, a: act }, crew.ids[victim]);
    crew.room.pump();
    expect(dealer.g!.log.length, 'the rightful seat was refused too — the check is too strict').toBe(before + 1);
  });

  it('a guest never sees its own cards, and the dealer never sends them', () => {
    const crew = track(openRoom());
    const guest = crew.at(1);
    const g = guest.g!;

    for (const p of g.hands[1]) expect(g.seen[p], 'the guest was shown its own hand').toBe(HIDDEN);
    for (const seat of [0, 2]) {
      for (const p of g.hands[seat]) {
        expect(g.seen[p], `seat ${seat}'s cards must be visible — that IS the game`).not.toBe(HIDDEN);
        expect(g.seen[p], `seat ${seat}'s card does not match the deck the dealer shuffled`).toBe(crew.truth[p]);
      }
    }

    // And nothing that reached this guest on the wire ever carried a card it is holding.
    const views = crew.room.delivered.filter((d) => d.to === 'b' && d.m.t === 'sync');
    expect(views.length, 'the guest was never sent a view').toBeGreaterThan(0);
    for (const v of views) {
      const msg = v.m as Extract<typeof v.m, { t: 'sync' }>;
      expect(msg.seat, 'the dealer unicast a guest somebody else’s seat').toBe(1);
      for (const p of g.hands[1]) expect(msg.seen[p], 'a view carried the recipient its own card').toBe(HIDDEN);
    }
  });
});

// ── (2) + (3) the rebuild ─────────────────────────────────────────────────────────────────────────

describe('a promoted dealer is told what it is holding, and lands exactly where the old one was', () => {
  it('it claims, the room tells it, and the replay is clean', () => {
    const crew = track(openRoom());
    const oldDealer = crew.at(0);
    play(crew, oldDealer, 12);
    expect(oldDealer.g!.over, 'the takeover must land mid-night').toBe(false);
    const was = position(oldDealer.g!);
    const myHand = crew.at(1).g!.hands[1].map((p) => crew.truth[p]);

    const claimsBefore = crew.room.msgs('claim').length;
    const tellsBefore = crew.room.msgs('tell').length;
    const newDealer = promote(crew, 0, 1);

    expect(crew.room.msgs('claim').length - claimsBefore, 'a promoted peer must announce it has the deck').toBe(1);
    expect(
      crew.room.msgs('tell').length - tellsBefore,
      'the surviving crewmate never answered — the new dealer is guessing at its own hand',
    ).toBe(1);
    expect(newDealer.rebuilding, 'the rebuild never finished, so nobody can move').toBe(false);
    expect(newDealer.dealerSeat, 'the UI must be able to name who is holding the deck').toBe(1);

    expect(
      newDealer.g!.hands[1].map((p) => newDealer.g!.seen[p]),
      'the promoted dealer did not learn its own hand from the `tell`',
    ).toEqual(myHand);
    expect(position(newDealer.g!), 'the replay landed on a different position than the dealer it inherited from').toEqual(
      was,
    );
  });

  it('a ply the old dealer committed and never told US about is recovered from a peer that heard it', () => {
    /**
     * The dealer commits, gets half its unicasts out, and the phone dies. One survivor has the ply
     * and the other does not — and it is the one WITHOUT it that wins the election. Without "the
     * longest clean log wins", the room silently rolls back a move that already happened, which is a
     * raise un-raising itself on one screen and not the other.
     */
    const crew = track(openRoom());
    const oldDealer = crew.at(0);
    play(crew, oldDealer, 8);
    while (oldDealer.g!.turn === 1) expect(step(crew, oldDealer), 'the night stalled').toBe(true);

    crew.room.silence('b'); // b's view of the next ply is lost in flight
    expect(step(crew, oldDealer), 'the night stalled').toBe(true);
    crew.room.restore('b');

    const truthLog = [...oldDealer.g!.log];
    expect(crew.at(1).g!.log.length, 'this fixture is meant to leave b one ply behind').toBe(truthLog.length - 1);
    expect(crew.at(2).g!.log, 'the other survivor must be the one that HAS the ply').toEqual(truthLog);

    const cBefore = [...crew.at(2).g!.seen];
    const blind = crew.at(1).g!.drawn; // the last position b knew about before the recovery
    const newDealer = promote(crew, 0, 1);

    expect(newDealer.rebuilding, 'the rebuild never finished').toBe(false);
    expect(
      newDealer.g!.log,
      'the promoted dealer rolled the night back to before a ply the room had already played',
    ).toEqual(truthLog);
    driveToEnd(crew, newDealer, 'the night froze after a recovered ply');

    /**
     * AND THE PRICE OF THE RECOVERY, BOUNDED. The recovered ply DREW a card, and the new dealer never
     * saw which one — nobody could tell it without also telling it its own hand — so it deals that one
     * position from its fresh shuffle. c, who did see it, watches that single card change. This is a
     * known gap in the protocol rather than an accident, and it is asserted here to hold the blast
     * radius to exactly the positions the recovered plies drew: anything earlier is a card somebody
     * had been living with for the whole night, and that must never move.
     */
    const cAfter = crew.at(2).g!.seen;
    const moved = cBefore
      .map((c, p) => (c !== HIDDEN && cAfter[p] !== c ? p : -1))
      .filter((p) => p >= 0 && p < blind);
    expect(moved, `positions ${moved.join(', ')} changed under a peer that had been looking at them`).toEqual([]);
  });

  it('the OTHER survivor is still in step with the new dealer afterwards', () => {
    const crew = track(openRoom());
    play(crew, crew.at(0), 12);
    const newDealer = promote(crew, 0, 1);
    const survivor = crew.at(2);

    expect(survivor.g!.log, 'the survivor fell behind at the moment of the handover').toEqual(newDealer.g!.log);
    expect(position(survivor.g!)).toEqual(position(newDealer.g!));
    for (const p of survivor.g!.hands[2]) {
      expect(survivor.g!.seen[p], 'the takeover showed the survivor its own hand').toBe(HIDDEN);
    }
  });
});

// ── (4) the pile is reshuffled; nothing anybody has seen moves ────────────────────────────────────

describe('the new dealer reshuffles the pile and rewrites nothing', () => {
  it('every dealt card is identical, and the undealt remainder is a genuine reshuffle', () => {
    const crew = track(openRoom());
    const oldDealer = crew.at(0);
    play(crew, oldDealer, 12);

    const drawn = oldDealer.g!.drawn;
    const old = [...orderOf(oldDealer)];
    const newDealer = promote(crew, 0, 1);
    const fresh = orderOf(newDealer);

    expect(fresh, 'the rebuilt deck is the wrong size').toHaveLength(deckSizeOf(crew.mode));
    expect(
      fresh.slice(0, drawn),
      'a card somebody had already been shown CHANGED — that is the one thing this game may never do',
    ).toEqual(old.slice(0, drawn));
    expect(
      sorted(fresh.slice(drawn)),
      'the remaining pile is not the same set of cards — the new dealer invented or lost one',
    ).toEqual(sorted(old.slice(drawn)));
    expect(
      fresh.slice(drawn),
      'the pile came back in the old order, which means it was reconstructed rather than reshuffled — and a reconstruction is a thing that can be wrong',
    ).not.toEqual(old.slice(drawn));
    expect(
      fresh.slice(drawn),
      'the pile came back in DECK order — that is what `countDown` hands over, so nothing shuffled it, and the next eight cards are 1,1,1,2,2… for anybody who can count',
    ).not.toEqual(sorted(fresh.slice(drawn)));

    // And the same claim again, stated without reference to the old deck at all: the pile is exactly
    // the cards nobody can account for.
    const left = buildDeck(suitsOf(crew.mode));
    for (let p = 0; p < drawn; p++) left.splice(left.indexOf(fresh[p]), 1);
    expect(sorted(fresh.slice(drawn)), 'the pile is not the deck minus what has been dealt').toEqual(sorted(left));
  });
});

// ── (5) THE ONE THAT MATTERS: the night keeps running ─────────────────────────────────────────────

describe('the night KEEPS RUNNING under the new dealer', () => {
  it('reaches a real ending, with real actions, after the dealer walked out', () => {
    const crew = track(openRoom());
    play(crew, crew.at(0), 12);
    const newDealer = promote(crew, 0, 1);
    const before = newDealer.g!.log.length;

    const taken = driveToEnd(crew, newDealer, 'the survivors are stuck on a frozen board — the night never ended');
    expect(taken, 'the night "ended" without anybody actually playing after the takeover').toBeGreaterThan(4);
    expect(newDealer.g!.log.length, 'driven actions did not reach the log').toBeGreaterThanOrEqual(before + taken);
    expect(newDealer.g!.reason, 'a finished night must say why it finished').not.toBeNull();
    expect(crew.room.ended.has('b'), 'the night ended and the new dealer’s screen was never told').toBe(true);

    // And the survivor that was NOT promoted saw the same ending rather than being left behind.
    const survivor = crew.at(2);
    expect(survivor.g!.over, 'the other survivor is still sitting on a live board').toBe(true);
    expect(survivor.g!.log, 'the two survivors ended on different histories').toEqual(newDealer.g!.log);
    expect(survivor.g!.plumes).toEqual(newDealer.g!.plumes);
  });

  it('holds in every mode, including the two with a sixth suit', () => {
    for (const modeId of ['vigil', 'prism', 'onyx']) {
      const crew = track(openRoom({ modeId, seed: 4242 }));
      play(crew, crew.at(0), 10);
      const newDealer = promote(crew, 0, 1);
      expect(newDealer.rebuilding, `${modeId}: the rebuild never finished`).toBe(false);
      driveToEnd(crew, newDealer, `${modeId}: the night froze after the dealer left`);
    }
  });

  it('holds at four, where two seats are still live peers', () => {
    const crew = track(openRoom({ ids: ['a', 'b', 'c', 'd'], seed: 777 }));
    play(crew, crew.at(0), 12);
    const newDealer = promote(crew, 0, 1);

    expect(crew.room.msgs('tell').length, 'both surviving crewmates can see the new dealer’s hand').toBe(2);
    driveToEnd(crew, newDealer, 'four crew, dealer gone, board frozen');
  });
});

// ── (6) a seat whose peer stops answering ─────────────────────────────────────────────────────────

describe('a seat nobody is behind is covered by the crew', () => {
  it('a peer that goes quiet mid-night is picked up, and the night reaches an ending', () => {
    const crew = track(openRoom());
    const dealer = crew.at(0);
    play(crew, dealer, 6);

    // The phone did not close the tab and no leave was ever observed. It simply stopped answering,
    // which is the failure mode `onPeerLeave` cannot see.
    crew.room.silence('c');
    expect(dealer.away.has(2), 'nobody has gone quiet long enough yet').toBe(false);

    const before = dealer.g!.log.length;
    driveToEnd(crew, dealer, 'the night stalled on the seat that stopped answering — nobody’s turn, for ever');

    expect(dealer.away.has(2), 'a seat with nobody answering must be picked up by the crew').toBe(true);
    expect(
      dealer.g!.log.slice(before).filter((a) => actSeat(a) === 2).length,
      'the crew never covered the silent seat — that seat is where the board froze',
    ).toBeGreaterThan(0);
  });

  it('the same holds AFTER a promotion, with one peer answering and one not', () => {
    const crew = track(openRoom({ ids: ['a', 'b', 'c', 'd'], seed: 777 }));
    play(crew, crew.at(0), 12);
    crew.room.silence('d');

    const newDealer = promote(crew, 0, 1);
    expect(newDealer.rebuilding, 'one answer is enough to rebuild — it must not wait for the silent one').toBe(false);
    expect(newDealer.away.has(0), 'the dealer that walked out must be covered immediately').toBe(true);

    driveToEnd(crew, newDealer, 'the night froze around the seat that never answered the new dealer');
    expect(newDealer.away.has(3), 'the silent seat was never picked up').toBe(true);
  });

  it('a seat we have simply NOT HEARD FROM YET is not the same as one that has gone', () => {
    /**
     * The silence timer measures from when we started listening. Measuring from zero instead makes
     * every unheard seat look like it has been silent since the epoch, so the very first tick writes
     * off a crewmate who is sitting right there — the crew starts raising their cards for them before
     * they have taken a single turn, and the player never even sees the board.
     *
     * A dropped opening `need` is all it takes, which is one lost packet.
     */
    const room = new Room();
    const ids = ['a', 'b', 'c'];
    ids.forEach((id, seat) => {
      if (seat === 2) room.silence(id); // its opening `need` never arrives
      room.spawn(id, {
        mode: MODES.vigil,
        round: 1,
        players: 3,
        mySeat: seat,
        bots: new Set<number>(),
        tier: TIER,
        isHost: seat === 0,
        names: ['A', 'B', 'C'],
        peerOfSeat: [...ids],
        seed: 99,
        botDelayMs: 1,
      });
    });
    room.pump();
    const dealer = room.get('a');
    room.restore('c');

    room.ticks(1000);
    expect(
      dealer.away.has(2),
      'a crewmate we have not heard a word from YET was written off as gone on the first tick',
    ).toBe(false);

    room.ticks(SILENT_MS + 2000);
    expect(dealer.away.has(2), 'a seat that has genuinely said nothing for the whole window must be covered').toBe(
      true,
    );
    room.destroyAll();
  });
});

// ── (7) a room that has collapsed to one ──────────────────────────────────────────────────────────

describe('a room down to one player is a walkover, not an eternal wait', () => {
  it('a two-player room whose partner vanishes reports alone()', () => {
    const crew = track(openRoom({ ids: ['a', 'b'], seed: 31_337 }));
    const dealer = crew.at(0);
    play(crew, dealer, 6);

    expect(dealer.alone(), 'a full room is not a walkover').toBe(false);
    crew.room.kill('b');
    dealer.peerLeft('b');

    expect(dealer.alone(), 'the last crewmate left and the night would wait for them for ever').toBe(true);

    /**
     * `alone()` used to be a signal for the screen and nothing more, and the night was left running.
     * That is what hung the game on production: with nobody to co-operate with, and — after a
     * takeover — nobody to say what the survivor is holding, the board is correct and it is simply
     * nobody's turn, for ever. It is an ENDING now, taken on the next tick.
     */
    dealer.tick();
    expect(dealer.g!.over, 'the room emptied out and the night carried on regardless').toBe(true);
    expect(dealer.g!.reason).toBe('alone');
  });

  it('and so does the survivor that was PROMOTED into an empty room', () => {
    const crew = track(openRoom({ ids: ['a', 'b'], seed: 31_337 }));
    play(crew, crew.at(0), 6);
    const survivor = promote(crew, 0, 1);

    expect(
      survivor.rebuilding,
      'there is nobody left who could answer, so waiting is three seconds of spinner for a message that cannot arrive',
    ).toBe(false);
    expect(survivor.alone(), 'the last player in the room must be told this is a walkover, not a game').toBe(true);
    expect(crew.room.msgs('tell'), 'there was nobody to answer the claim').toHaveLength(0);
  });
});

// ── (8) the structural guard: only the dealer may drive a bot ─────────────────────────────────────

describe('only the peer holding the deck may drive a bot', () => {
  it('viewFor THROWS for a guest asked to think for somebody else', () => {
    const crew = track(openRoom());
    const dealer = crew.at(0);
    const guest = crew.at(1);

    for (const seat of [0, 2]) {
      expect(
        () => viewFor(guest.g!, seat),
        `a guest built a view for seat ${seat} out of a hand it cannot see — it would produce a plausible, DIFFERENT action from the dealer's and nobody would ever know`,
      ).toThrow(/only the peer holding the deck/);
      expect(() => viewFor(dealer.g!, seat), 'the dealer can see everything and must not throw').not.toThrow();
    }

    // Its OWN seat is the one view a guest can honestly build — that is what the UI renders from.
    expect(() => viewFor(guest.g!, 1), 'a guest must still be able to reason about its own hand').not.toThrow();
  });

  it('Session.maybeBot therefore never emits an action from a guest', () => {
    const crew = track(openRoom());
    const guest = crew.at(1);
    // Everything that would make a DEALER play: seats marked as bots, and a seat marked away.
    guest.bots = new Set([0, 2]);
    guest.peerLeft('a');
    const logBefore = guest.g!.log.length;
    const actsBefore = crew.room.msgs('act').length;

    idle(crew, 5000);

    expect(guest.g!.log.length, 'a guest advanced the shared history on its own').toBe(logBefore);
    expect(crew.room.msgs('act').length, 'a guest proposed a move for a seat that is not its own').toBe(actsBefore);
  });

  it('and a guest cannot submit for anybody else either', () => {
    const crew = track(openRoom());
    const dealer = crew.at(0);
    const guest = crew.at(1);
    const other = (dealer.g!.turn + 1) % 3;
    expect(guest.submit(packRaise(other === 1 ? 2 : other, 0)), 'a guest proposed a move for another seat').toBe(false);
  });
});

// ── the walkover ──────────────────────────────────────────────────────────────────────────────────

describe('a room that empties out ends, rather than hanging', () => {
  /**
   * THE BUG THIS SECTION EXISTS FOR, found by closing the host's tab on the live site.
   *
   * When the dealer leaves a TWO-player room the survivor is promoted and asks the room what it is
   * holding — and there is nobody left to answer. So its own hand stays HIDDEN, `viewFor` correctly
   * refuses to build a view for the seat the crew's bot is supposed to be covering, and the night
   * stops dead on a board that looks completely fine and where it is simply nobody's turn. Measured
   * on production: ninety attempts to take a turn, and not one byte of state changed.
   *
   * A co-op has nobody to award the win to, so the honest ending is to stop, keep the score, and
   * show the summary — the rule that every peer reaches the results outranks tidiness about how.
   */
  it('concedes as a walkover when the last peer goes, and the survivor reaches the summary', () => {
    const crew = track(openRoom({ ids: ['a', 'b'] }));
    const survivor = promote(crew, 0, 1);
    crew.room.ticks(CLAIM_MS + 4000);

    expect(survivor.alone()).toBe(true);
    expect(survivor.g!.over, 'the survivor is sitting on a board that will never move again').toBe(true);
    expect(survivor.g!.reason).toBe('alone');
    expect(crew.room.ended.has('b'), 'the survivor never reached the summary').toBe(true);
  });

  it('keeps whatever the crew had raised rather than zeroing it', () => {
    const crew = track(openRoom({ ids: ['a', 'b'] }));
    const before = crew.at(0).g!.plumes.reduce((x, y) => x + y, 0);
    const survivor = promote(crew, 0, 1);
    crew.room.ticks(CLAIM_MS + 4000);
    expect(survivor.g!.plumes.reduce((x, y) => x + y, 0)).toBe(before);
  });

  it('does NOT walk over while somebody else is still in the room', () => {
    const crew = track(openRoom({ ids: ['a', 'b', 'c'] }));
    const promoted = promote(crew, 0, 1);
    crew.room.ticks(CLAIM_MS + 4000);
    expect(promoted.alone()).toBe(false);
    expect(promoted.g!.over, 'a three-player room lost one peer and gave up').toBe(false);
  });
});
