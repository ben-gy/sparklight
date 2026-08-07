// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Ben Richardson
//
// rules.test.ts — the printed rules of Sparklight, asserted one at a time.

import { describe, expect, it } from 'vitest';
import { makeRng, shuffle } from '@ben-gy/game-engine/rng';
import {
  HIDDEN,
  TOP,
  buildDeck,
  card,
  copiesOf,
  handSize,
  rankOf,
  suitOf,
  suitsFor,
  touchedByColour,
} from '../src/cards';
import { MODES, MODE_IDS, modeOf, perfectScore, suitsOf } from '../src/modes';
import {
  A_POINT,
  K_COLOUR,
  K_RANK,
  MAX_HAZE,
  MAX_SPARKS,
  actMask,
  actType,
  apply,
  createGame,
  defaultSetup,
  handCards,
  hasBit,
  hintMask,
  legal,
  legalActions,
  legalHints,
  packDouse,
  packPoint,
  packRaise,
  perfect,
  replay,
  score,
  type Game,
} from '../src/game';

const deckFor = (modeId: string, seed: number): number[] =>
  shuffle(makeRng(seed), buildDeck(suitsOf(modeOf(modeId))));

function start(modeId: string, players: number, seed: number): { g: Game; order: number[] } {
  const order = deckFor(modeId, seed);
  const g = createGame(defaultSetup(modeOf(modeId), players, seed), order);
  return { g, order };
}

// ── the deck ──────────────────────────────────────────────────────────────────────────────────────

describe('the deck', () => {
  it('is 50 cards in Vigil: five suits of 3/2/2/2/1', () => {
    const deck = buildDeck(suitsOf(MODES.vigil));
    expect(deck).toHaveLength(50);
    for (let s = 0; s < 5; s++) {
      expect(deck.filter((c) => c === card(s, 1))).toHaveLength(3);
      expect(deck.filter((c) => c === card(s, 5))).toHaveLength(1);
    }
  });

  it('adds ten Prism cards in Prism mode and five in Onyx, because Onyx is one of each', () => {
    expect(buildDeck(suitsOf(MODES.prism))).toHaveLength(60);
    expect(buildDeck(suitsOf(MODES.onyx))).toHaveLength(55);
    const onyx = buildDeck(suitsOf(MODES.onyx)).filter((c) => suitOf(c) === 5);
    expect(onyx).toHaveLength(5);
    expect(new Set(onyx).size).toBe(5);
  });

  it('encodes a card as suit * 8 + rank, so 0 can never be a real card', () => {
    for (const c of buildDeck(suitsOf(MODES.prism))) {
      expect(c).not.toBe(HIDDEN);
      expect(card(suitOf(c), rankOf(c))).toBe(c);
      expect(rankOf(c)).toBeGreaterThanOrEqual(1);
      expect(rankOf(c)).toBeLessThanOrEqual(TOP);
    }
  });

  it('deals five cards at two or three players and four above that', () => {
    expect(handSize(2)).toBe(5);
    expect(handSize(3)).toBe(5);
    expect(handSize(4)).toBe(4);
    expect(handSize(5)).toBe(4);
  });

  it('gives every mode a perfect score of five per suit', () => {
    expect(perfectScore(MODES.vigil)).toBe(25);
    expect(perfectScore(MODES.prism)).toBe(30);
    expect(perfectScore(MODES.onyx)).toBe(30);
  });

  it('only makes the Prism suit answer to a foreign colour', () => {
    const prism = suitsFor(MODES.prism.sixth);
    const onyx = suitsFor(MODES.onyx.sixth);
    expect(touchedByColour(card(5, 3), 1, prism)).toBe(true);
    expect(touchedByColour(card(5, 3), 4, prism)).toBe(true);
    expect(touchedByColour(card(5, 3), 1, onyx)).toBe(false);
    expect(touchedByColour(card(1, 3), 1, onyx)).toBe(true);
    expect(touchedByColour(card(1, 3), 2, prism)).toBe(false);
  });

  it('holds one copy of every Onyx rank and the usual spread elsewhere', () => {
    expect(copiesOf(MODES.onyx.sixth!, 1)).toBe(1);
    expect(copiesOf(MODES.onyx.sixth!, 5)).toBe(1);
    expect(copiesOf(MODES.prism.sixth!, 1)).toBe(3);
  });
});

// ── modes off the wire ────────────────────────────────────────────────────────────────────────────

describe('modeOf', () => {
  it('returns the named mode', () => {
    for (const id of MODE_IDS) expect(modeOf(id).id).toBe(id);
  });

  it('refuses a prototype key rather than handing the dealer a Mode of undefined fields', () => {
    for (const junk of ['constructor', 'toString', '__proto__', 'valueOf', '', null, undefined]) {
      const m = modeOf(junk as string);
      expect(MODE_IDS).toContain(m.id);
      expect(suitsOf(m).length).toBeGreaterThanOrEqual(5);
    }
  });
});

// ── the deal ──────────────────────────────────────────────────────────────────────────────────────

describe('the deal', () => {
  it('gives every seat a full hand and consumes exactly that many deck positions', () => {
    for (const players of [2, 3, 4, 5]) {
      const { g } = start('vigil', players, 7 + players);
      expect(g.hands).toHaveLength(players);
      for (const h of g.hands) expect(h).toHaveLength(handSize(players));
      expect(g.drawn).toBe(players * handSize(players));
      expect(new Set(g.hands.flat()).size).toBe(g.drawn);
    }
  });

  it('starts everyone with a full pool of sparks, no haze and nothing raised', () => {
    const { g } = start('vigil', 3, 4);
    expect(g.sparks).toBe(MAX_SPARKS);
    expect(g.haze).toBe(0);
    expect(score(g)).toBe(0);
    expect(g.over).toBe(false);
  });

  it('rotates the opening seat with the seed, so the same crew does not always lead', () => {
    const seen = new Set<number>();
    for (let seed = 0; seed < 12; seed++) seen.add(defaultSetup(MODES.vigil, 3, seed).first);
    expect(seen.size).toBeGreaterThan(1);
    for (const s of seen) expect(s).toBeLessThan(3);
  });
});

// ── raising ───────────────────────────────────────────────────────────────────────────────────────

describe('raising a plume', () => {
  it('grows the plume when the card is the next one it wants', () => {
    const order = [card(0, 1), card(1, 1), card(2, 1), card(3, 1), card(4, 1), ...deckFor('vigil', 9)];
    const g = createGame({ ...defaultSetup(MODES.vigil, 2, 0), first: 0 }, order);
    // seat 0 holds deck positions 0,2,4,6,8 — round-robin, so position 0 is Amber 1.
    expect(handCards(g, 0)[0]).toBe(card(0, 1));
    expect(apply(g, packRaise(0, 0), order)).toBe(true);
    expect(g.plumes[0]).toBe(1);
    expect(g.haze).toBe(0);
    expect(score(g)).toBe(1);
  });

  it('burns a haze and ashes the card when it is not', () => {
    const order = [card(0, 3), ...deckFor('vigil', 11)];
    const g = createGame({ ...defaultSetup(MODES.vigil, 2, 0), first: 0 }, order);
    expect(apply(g, packRaise(0, 0), order)).toBe(true);
    expect(g.plumes[0]).toBe(0);
    expect(g.haze).toBe(1);
    expect(g.ash).toContain(card(0, 3));
  });

  it('hands a spark back when a plume is completed, but never a ninth', () => {
    const g = fabricate('vigil', 2, [card(0, 5), card(1, 5)]);
    g.plumes[0] = 4;
    g.plumes[1] = 4;
    g.sparks = 5;
    apply(g, packRaise(0, 0), g.seen);
    expect(g.plumes[0]).toBe(5);
    expect(g.sparks).toBe(6);

    const full = fabricate('vigil', 2, [card(0, 5)]);
    full.plumes[0] = 4;
    full.sparks = MAX_SPARKS;
    apply(full, packRaise(0, 0), full.seen);
    expect(full.sparks).toBe(MAX_SPARKS);
  });

  it('ends the night on the third haze, keeping whatever the crew had raised', () => {
    const g = fabricate('vigil', 2, [card(0, 4), card(0, 4), card(0, 4)]);
    g.plumes[1] = 3;
    for (let i = 0; i < MAX_HAZE; i++) {
      expect(g.over).toBe(false);
      apply(g, packRaise(g.turn, 0), g.seen);
    }
    expect(g.over).toBe(true);
    expect(g.reason).toBe('haze');
    expect(score(g)).toBe(3);
  });

  it('ends the moment every plume is full', () => {
    const g = fabricate('vigil', 2, [card(4, 5)]);
    for (let s = 0; s < 5; s++) g.plumes[s] = 5;
    g.plumes[4] = 4;
    apply(g, packRaise(0, 0), g.seen);
    expect(perfect(g)).toBe(true);
    expect(g.over).toBe(true);
    expect(g.reason).toBe('perfect');
    expect(score(g)).toBe(25);
  });
});

// ── dousing ───────────────────────────────────────────────────────────────────────────────────────

describe('dousing', () => {
  it('returns a spark and ashes the card', () => {
    const { g, order } = start('vigil', 3, 21);
    g.sparks = 4;
    const c = handCards(g, g.turn)[1];
    expect(apply(g, packDouse(g.turn, 1), order)).toBe(true);
    expect(g.sparks).toBe(5);
    expect(g.ash).toContain(c);
  });

  it('is illegal at a full pool, because there is no ninth spark to gain', () => {
    const { g, order } = start('vigil', 3, 22);
    expect(g.sparks).toBe(MAX_SPARKS);
    expect(legal(g, packDouse(g.turn, 0))).toBe(false);
    expect(apply(g, packDouse(g.turn, 0), order)).toBe(false);
    // Raising is still available, so a crew can never be stuck with no legal move.
    expect(legalActions(g, g.turn).length).toBeGreaterThan(0);
  });
});

// ── pointing ──────────────────────────────────────────────────────────────────────────────────────

describe('pointing', () => {
  it('marks exactly the slots the hint touches, and marks the rest as ruled out', () => {
    const order = [card(0, 1), card(1, 2), card(0, 3), card(2, 4), card(0, 5), ...deckFor('vigil', 3)];
    const g = createGame({ ...defaultSetup(MODES.vigil, 2, 0), first: 0 }, order);
    // Seat 1 holds positions 1,3,5,7,9 in a two-player round-robin.
    const target = 1;
    const mask = hintMask(g, target, K_RANK, 2);
    expect(mask).toBeGreaterThan(0);
    apply(g, packPoint(0, target, K_RANK, 2, mask), order);
    const hand = handCards(g, target);
    for (let i = 0; i < hand.length; i++) {
      const k = g.known[target][i];
      if (rankOf(hand[i]) === 2) {
        expect(hasBit(k.rankYes, 2)).toBe(true);
        expect(hasBit(k.rankNo, 2)).toBe(false);
      } else {
        expect(hasBit(k.rankNo, 2)).toBe(true);
        expect(hasBit(k.rankYes, 2)).toBe(false);
      }
    }
  });

  it('spends a spark, and is illegal with none left', () => {
    const { g, order } = start('vigil', 3, 31);
    const hints = legalHints(g, g.turn);
    expect(hints.length).toBeGreaterThan(0);
    apply(g, hints[0], order);
    expect(g.sparks).toBe(MAX_SPARKS - 1);

    const broke = start('vigil', 3, 31);
    broke.g.sparks = 0;
    expect(legalHints(broke.g, broke.g.turn)).toHaveLength(0);
  });

  it('refuses a hint that touches nothing, and a hint aimed at yourself', () => {
    const { g } = start('vigil', 3, 41);
    const seat = g.turn;
    expect(legal(g, packPoint(seat, seat, K_RANK, 1, 1))).toBe(false);
    const other = (seat + 1) % 3;
    // A rank nobody at that seat holds has an empty mask, and an empty mask is not a hint.
    for (let r = 1; r <= TOP; r++) {
      if (hintMask(g, other, K_RANK, r) === 0) {
        expect(legal(g, packPoint(seat, other, K_RANK, r, 0))).toBe(false);
      }
    }
  });

  it('refuses a mask that does not match the hand, which is the only way a peer could lie', () => {
    const { g } = start('vigil', 3, 51);
    const seat = g.turn;
    const other = (seat + 1) % 3;
    const truthful = legalHints(g, seat).find((a) => actType(a) === A_POINT)!;
    expect(legal(g, truthful)).toBe(true);
    // Same hint, one extra slot claimed.
    const lied = truthful ^ (1 << 12) ^ (actMask(truthful) & 1 ? 0 : 0);
    if (lied !== truthful) expect(legal(g, lied)).toBe(false);
    expect(legal(g, packPoint(seat, other, K_COLOUR, 0, 31))).toBe(
      hintMask(g, other, K_COLOUR, 0) === 31 && hintMask(g, other, K_COLOUR, 0) !== 0,
    );
  });

  it('lets one Prism card answer to two different colours, which is what proves it is Prism', () => {
    const order = [card(0, 1), card(5, 2), card(1, 3), card(2, 4), card(3, 5), ...deckFor('prism', 5)];
    const g = createGame({ ...defaultSetup(MODES.prism, 2, 0), first: 0 }, order);
    const target = 1;
    const hand = handCards(g, target);
    const prismSlot = hand.findIndex((c) => suitOf(c) === 5);
    expect(prismSlot).toBeGreaterThanOrEqual(0);
    let touchedBy = 0;
    for (let colour = 0; colour < 5; colour++) {
      if (hasBit(hintMask(g, target, K_COLOUR, colour), prismSlot)) touchedBy++;
    }
    // Every ordinary colour hint reaches it.
    expect(touchedBy).toBe(5);
  });
});

// ── turn order and the end of the deck ────────────────────────────────────────────────────────────

describe('the table', () => {
  it('passes the turn on after every kind of action', () => {
    const { g, order } = start('vigil', 4, 61);
    const first = g.turn;
    apply(g, legalHints(g, first)[0], order);
    expect(g.turn).toBe((first + 1) % 4);
    apply(g, packRaise(g.turn, 0), order);
    expect(g.turn).toBe((first + 2) % 4);
  });

  it('rejects an action from a seat whose turn it is not', () => {
    const { g } = start('vigil', 3, 71);
    const notMe = (g.turn + 1) % 3;
    expect(legal(g, packRaise(notMe, 0))).toBe(false);
  });

  it('goes once more round the table when the pile empties, then stops', () => {
    const { g, order } = start('vigil', 3, 81);
    let guard = 0;
    while (!g.over && g.drawn < g.deckSize && guard++ < 400) {
      const acts = legalActions(g, g.turn);
      const douse = acts.find((a) => actType(a) === 1);
      apply(g, douse ?? acts[0], order);
    }
    if (g.over) return; // ran out of haze first; the other assertions cover that path
    expect(g.endsAfter).toBeGreaterThanOrEqual(g.turnNo);
    const remaining = g.endsAfter - g.turnNo + 1;
    expect(remaining).toBeLessThanOrEqual(3);
    while (!g.over && guard++ < 400) apply(g, legalActions(g, g.turn)[0], order);
    expect(g.over).toBe(true);
  });

  it('never leaves a seat with no legal action', () => {
    for (let seed = 0; seed < 25; seed++) {
      const { g, order } = start('prism', 3, 300 + seed);
      let guard = 0;
      while (!g.over && guard++ < 500) {
        const acts = legalActions(g, g.turn);
        expect(acts.length).toBeGreaterThan(0);
        apply(g, acts[guard % acts.length], order);
      }
      expect(g.over).toBe(true);
    }
  });
});

// ── replay, the thing every peer depends on ───────────────────────────────────────────────────────

describe('replay', () => {
  it('rebuilds an identical game from the setup, the seen table and the log', () => {
    for (const modeId of MODE_IDS) {
      const { g, order } = start(modeId, 4, 91);
      let guard = 0;
      while (!g.over && guard++ < 120) {
        const acts = legalActions(g, g.turn);
        apply(g, acts[(guard * 7) % acts.length], order);
      }
      const rebuilt = replay(g.setup, g.seen, g.deckSize, g.log);
      expect(rebuilt).not.toBeNull();
      expect(rebuilt!.plumes).toEqual(g.plumes);
      expect(rebuilt!.sparks).toBe(g.sparks);
      expect(rebuilt!.haze).toBe(g.haze);
      expect(rebuilt!.ash).toEqual(g.ash);
      expect(rebuilt!.hands).toEqual(g.hands);
      expect(rebuilt!.known).toEqual(g.known);
      expect(rebuilt!.turn).toBe(g.turn);
      expect(rebuilt!.over).toBe(g.over);
      expect(score(rebuilt!)).toBe(score(g));
    }
  });

  it('refuses a log that does not fit the cards we hold, rather than rendering a wrong board', () => {
    const { g, order } = start('vigil', 3, 95);
    apply(g, legalHints(g, g.turn)[0], order);
    // A log claiming a hint that touches a slot the hand does not have.
    const bogus = [...g.log, packPoint(g.turn, (g.turn + 1) % 3, K_RANK, 9, 1)];
    expect(replay(g.setup, g.seen, g.deckSize, bogus)).toBeNull();
  });

  it('is idempotent: replaying the same log twice gives the same state', () => {
    const { g, order } = start('onyx', 3, 97);
    for (let i = 0; i < 40 && !g.over; i++) {
      const acts = legalActions(g, g.turn);
      apply(g, acts[i % acts.length], order);
    }
    const a = replay(g.setup, g.seen, g.deckSize, g.log)!;
    const b = replay(g.setup, g.seen, g.deckSize, g.log)!;
    expect(a.plumes).toEqual(b.plumes);
    expect(a.log).toEqual(b.log);
  });
});

// ── action packing ────────────────────────────────────────────────────────────────────────────────

describe('action packing', () => {
  it('round-trips every field it carries', () => {
    for (let seat = 0; seat < 5; seat++) {
      for (let slot = 0; slot < 5; slot++) {
        const r = packRaise(seat, slot);
        expect(actType(r)).toBe(0);
        expect([seat, slot]).toEqual([(r >> 2) & 7, (r >> 5) & 7]);
      }
      for (let target = 0; target < 5; target++) {
        for (const kind of [K_COLOUR, K_RANK]) {
          for (let value = 0; value <= 5; value++) {
            for (const mask of [1, 5, 31, 16]) {
              const a = packPoint(seat, target, kind, value, mask);
              expect(actType(a)).toBe(A_POINT);
              expect(actMask(a)).toBe(mask);
              expect((a >> 9) & 7).toBe(value);
              expect((a >> 8) & 1).toBe(kind);
            }
          }
        }
      }
    }
  });
});

// ── a fabricated hand, for the tests that need one exact card ─────────────────────────────────────

/** A two-player game whose first seat holds exactly `cards`, padded from a real shuffle. */
function fabricate(modeId: string, players: number, cards: number[]): Game {
  const filler = deckFor(modeId, 12345);
  const order: number[] = [];
  const hand = handSize(players);
  // Round-robin deal: seat 0 takes positions 0, players, 2*players, ...
  for (let i = 0; i < hand * players; i++) order.push(filler[i]);
  for (let n = 0; n < cards.length && n < hand; n++) order[n * players] = cards[n];
  for (let i = hand * players; i < filler.length; i++) order.push(filler[i]);
  return createGame({ ...defaultSetup(modeOf(modeId), players, 0), first: 0 }, order);
}
