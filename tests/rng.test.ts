// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Ben Richardson
//
// rng.test.ts — the P2P determinism invariant, and the ONE place Sparklight deliberately breaks it.
//
// Everything two peers must agree on is derived from the shared round seed and never sent: the mode,
// the hand size, and the opening seat. Everything else travels as the log, replayed from scratch on
// every message. If any of that is not bit-identical the night is quietly broken, and in a co-op with
// hidden hands a desync does not show up as a wrong pixel — it shows up as one peer being told the
// sky filled while the other is still playing.
//
// AND THE EXCEPTION, WHICH IS THE WHOLE POINT OF THIS GAME'S NETCODE. The DECK must NOT be derivable
// from the round seed. The seed is broadcast by the rematch protocol to every peer and every
// spectator, so a deck derived from it is not merely "your own hand leaked" — it is the entire future
// order of the draw pile, handed to everybody, in a game whose scarce resource is telling somebody
// what they are holding. So the dealer mints its shuffle seed locally and never sends it, and the
// test below is what stops that quietly regressing into `seed ^ someConstant`, which reads as private
// and is not.

import { describe, expect, it } from 'vitest';
import { makeRng, newSeed, shuffle } from '@ben-gy/game-engine/rng';
import { buildDeck, handSize } from '../src/cards';
import { MODES, MODE_IDS, modeOf, suitsOf } from '../src/modes';
import { DEFAULT_TIER, decide, tierOf, viewFor } from '../src/bot';
import {
  apply,
  createGame,
  defaultSetup,
  legalActions,
  replay,
  score,
  type Game,
  type Setup,
} from '../src/game';
import { Session, deckSizeOf } from '../src/session';
import { Room } from './helpers/bus';

const PLAYERS = [2, 3, 4, 5];
const TIER = tierOf(DEFAULT_TIER);

const orderOf = (s: Session): number[] => (s as unknown as { order: number[] }).order;
const sorted = (xs: number[]): number[] => [...xs].sort((a, b) => a - b);

/** Everything that distinguishes one position from another. A whole-object snapshot on purpose: a
 *  field left out of it is a field a desync could hide in. */
function position(g: Game): string {
  return JSON.stringify({
    plumes: g.plumes,
    ash: g.ash,
    sparks: g.sparks,
    haze: g.haze,
    turn: g.turn,
    turnNo: g.turnNo,
    drawn: g.drawn,
    endsAfter: g.endsAfter,
    over: g.over,
    reason: g.reason,
    hands: g.hands,
    known: g.known,
    log: g.log,
  });
}

/** A whole night driven by a fixed rotation through `apply()`, so this tests the MACHINE. */
function playThrough(modeId: string, players: number, seed: number): { g: Game; order: number[] } {
  const mode = modeOf(modeId);
  const order = shuffle(makeRng(seed), buildDeck(suitsOf(mode)));
  const g = createGame(defaultSetup(mode, players, seed), order);
  let n = 0;
  while (!g.over) {
    if (++n > 400) throw new Error('rng: the night never terminated');
    const acts = legalActions(g, g.turn);
    if (acts.length === 0) throw new Error('rng: a seat with no legal action');
    if (!apply(g, acts[(n * 7) % acts.length], order)) throw new Error('rng: a legal action was refused');
  }
  return { g, order };
}

// ── the generator ─────────────────────────────────────────────────────────────────────────────────

describe('the generator itself', () => {
  it('the same seed produces the same stream', () => {
    const a = makeRng(12345);
    const b = makeRng(12345);
    expect(Array.from({ length: 200 }, () => a())).toEqual(Array.from({ length: 200 }, () => b()));
  });

  it('a different seed produces a different stream', () => {
    const a = makeRng(1);
    const b = makeRng(2);
    expect(Array.from({ length: 50 }, () => a())).not.toEqual(Array.from({ length: 50 }, () => b()));
  });

  it('stays inside [0, 1)', () => {
    const r = makeRng(99);
    for (let i = 0; i < 5000; i++) {
      const v = r();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('shuffles identically from the same seed, and keeps every card', () => {
    const deck = buildDeck(suitsOf(MODES.prism));
    const a = shuffle(makeRng(777), deck);
    const b = shuffle(makeRng(777), deck);
    expect(a).toEqual(b);
    expect(sorted(a), 'a shuffle that loses or duplicates a card is not a permutation').toEqual(sorted(deck));
    expect(a, 'a shuffle that never moves anything is not a shuffle').not.toEqual(deck);
  });

  it('newSeed produces a fresh 32-bit value', () => {
    const seeds = new Set(Array.from({ length: 200 }, () => newSeed()));
    expect(seeds.size).toBeGreaterThan(150);
    for (const s of seeds) {
      expect(Number.isInteger(s)).toBe(true);
      expect(s).toBeGreaterThanOrEqual(0);
      expect(s).toBeLessThan(2 ** 32);
    }
  });
});

// ── what every peer derives from the shared seed ──────────────────────────────────────────────────

describe('two peers holding the same round seed agree without being told', () => {
  it('defaultSetup is byte-identical, at every count and in every mode', () => {
    let setups = 0;
    for (const id of MODE_IDS) {
      const mode = modeOf(id);
      for (const players of PLAYERS) {
        for (const seed of [0, 1, 424242, 2 ** 31, 4294967295]) {
          const where = `${id}/${players}P/s${seed}`;
          const a: Setup = defaultSetup(mode, players, seed);
          const b: Setup = defaultSetup(mode, players, seed);
          expect(b, `${where}: two peers built different setups`).toEqual(a);
          expect(a.hand, `${where}: wrong hand size`).toBe(handSize(players));
          expect(a.first, `${where}: the opening seat is not a seat`).toBeLessThan(players);
          expect(a.first, `${where}: the opening seat is not a seat`).toBeGreaterThanOrEqual(0);
          setups++;
        }
      }
    }
    expect(setups).toBeGreaterThan(50);
  });

  it('a different seed moves the opening seat — otherwise the agreement above is vacuous', () => {
    const firsts = new Set(Array.from({ length: 30 }, (_, i) => defaultSetup(MODES.vigil, 4, i).first));
    expect(firsts.size, 'every seed opens on the same seat, so the seed is not reaching the setup').toBeGreaterThan(1);
  });

  it('every mode’s deck size is fixed and public, because endsAfter is armed off it', () => {
    expect(deckSizeOf(MODES.vigil)).toBe(50);
    expect(deckSizeOf(MODES.prism)).toBe(60);
    expect(deckSizeOf(MODES.onyx)).toBe(55);
  });
});

// ── and the one thing NO peer may derive ──────────────────────────────────────────────────────────

describe('the deck is NOT derivable from anything a peer has been sent', () => {
  const dealWith = (seed: number): number[] => {
    const room = new Room();
    const s = room.spawn('h', {
      mode: MODES.vigil,
      round: 1,
      players: 3,
      mySeat: 0,
      bots: new Set<number>(),
      tier: TIER,
      isHost: true,
      names: ['A', 'B', 'C'],
      peerOfSeat: ['h', 'p1', 'p2'],
      seed,
    });
    const order = [...orderOf(s)];
    room.destroyAll();
    return order;
  };

  it('two dealers handed the SAME round seed shuffle different decks', () => {
    const a = dealWith(4242);
    const b = dealWith(4242);
    expect(sorted(a), 'the deal is not a permutation of the deck').toEqual(sorted(buildDeck(suitsOf(MODES.vigil))));
    expect(
      b,
      'the pile is a pure function of the round seed, which the rematch protocol broadcasts to every peer and spectator — every client could compute the whole future of the draw pile',
    ).not.toEqual(a);
  });

  it('but the opening seat, which every peer DOES derive, still agrees', () => {
    const setup = defaultSetup(MODES.vigil, 3, 4242);
    expect(defaultSetup(MODES.vigil, 3, 4242)).toEqual(setup);
  });
});

// ── the log is the only history ───────────────────────────────────────────────────────────────────

describe('the same log replays to the same position on both peers', () => {
  it('holds for every mode at every table', () => {
    let replayed = 0;
    for (const id of MODE_IDS) {
      for (const players of PLAYERS) {
        for (let i = 0; i < 3; i++) {
          const seed = i * 4099 + 3 + players * 7919;
          const where = `${id}/${players}P/s${seed}`;
          const { g, order } = playThrough(id, players, seed);
          const peer = replay(g.setup, order, g.deckSize, g.log);
          expect(peer, `${where}: the log was rejected by the other peer`).not.toBeNull();
          expect(position(peer!), `${where}: the two peers ended on different positions`).toBe(position(g));
          expect(score(peer!)).toBe(score(g));
          replayed++;
        }
      }
    }
    expect(replayed).toBe(MODE_IDS.length * PLAYERS.length * 3);
  });

  it('a PREFIX of the log lands where the dealer was at that point — a peer catching up mid-night', () => {
    const { g, order } = playThrough('prism', 4, 20_260_807);
    expect(g.log.length).toBeGreaterThan(8);

    const walk = createGame(g.setup, order);
    for (let k = 0; k < g.log.length; k++) {
      expect(apply(walk, g.log[k], order), `action ${k} was refused on the second run`).toBe(true);
      const late = replay(g.setup, order, g.deckSize, g.log.slice(0, k + 1));
      expect(late, `prefix of ${k + 1} rejected`).not.toBeNull();
      expect(position(late!), `a peer that joined at action ${k} saw a different position`).toBe(position(walk));
    }
    expect(position(walk)).toBe(position(g));
  });

  it('nothing in the rules or the crew reaches for Math.random', () => {
    const real = Math.random;
    Math.random = () => {
      throw new Error('the night rolled its own dice instead of replaying the log');
    };
    // Collected rather than asserted inside the stub: a failure in there would be reported against a
    // globally broken Math.random, which is a confusing way to read a real failure.
    const ends: string[] = [];
    try {
      for (const id of MODE_IDS) {
        for (const players of PLAYERS) {
          const mode = modeOf(id);
          const order = shuffle(makeRng(8675_309), buildDeck(suitsOf(mode)));
          const g = createGame(defaultSetup(mode, players, 8675_309), order);
          let n = 0;
          while (!g.over && n++ < 400) {
            const seat = g.turn;
            apply(g, decide(viewFor(g, seat), seat, TIER).action, order);
          }
          ends.push(`${id}/${players}P:${g.over}`);
        }
      }
    } finally {
      Math.random = real;
    }
    expect(ends.length).toBe(MODE_IDS.length * PLAYERS.length);
    expect(ends.every((e) => e.endsWith(':true')), `a night did not finish: ${ends.join(', ')}`).toBe(true);
  });
});
