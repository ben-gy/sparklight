// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Ben Richardson
//
// bot-view.test.ts — THE INFORMATION GATE.
//
// In a versus game a peeking bot is a cheap opponent. In a co-op built entirely out of hidden
// information it is worse than that: the crew is meant to be deducing each other, and a crewmate
// that already knows the answer turns every night into a puppet show whose outcome was decided at
// the deal. Nothing on screen would look wrong. No player could ever prove it. Which is exactly why
// it has to be proved here.
//
// Four independent layers, because each one alone has a hole:
//
//   1. `viewFor` MASKS the seat's own cards — the direct check.
//   2. `viewFor` THROWS when the caller cannot see enough to drive a seat honestly, so a guest can
//      never quietly produce a different action from the dealer's.
//   3. A DEEP SCAN walks the whole view object for any array that corresponds to the seat's real
//      hand, so a leak two levels down inside a field nobody thinks about is still caught.
//   4. A HAND SWAP replaces the seat's actual cards with different legal ones and asserts the
//      decision does not move. This is the one that catches a bot which consults its own hand only
//      sometimes — a conditional peek passes every static check by luck.
//
// And the scan is shown to have TEETH against a deliberately leaky view, because a scan that walks
// nothing reports a clean sweep for ever.

import { describe, expect, it } from 'vitest';
import { makeRng, shuffle } from '@ben-gy/game-engine/rng';
import { HIDDEN, buildDeck } from '../src/cards';
import { MODE_IDS, modeOf, suitsOf } from '../src/modes';
import { apply, createGame, defaultSetup, legalActions, type Game } from '../src/game';
import { TIER_IDS, decide, tierOf, viewFor } from '../src/bot';
import { handView } from '../src/view';
import { maskFor } from '../src/session';

function playTo(modeId: string, players: number, seed: number, plies: number): { g: Game; order: number[] } {
  const mode = modeOf(modeId);
  const order = shuffle(makeRng(seed), buildDeck(suitsOf(mode)));
  const g = createGame(defaultSetup(mode, players, seed), order);
  const tier = tierOf('sharp');
  for (let i = 0; i < plies && !g.over; i++) {
    const a = decide(viewFor(g, g.turn), g.turn, tier).action;
    if (!apply(g, a, order)) apply(g, legalActions(g, g.turn)[0], order);
  }
  return { g, order };
}

// ── 1. the mask ───────────────────────────────────────────────────────────────────────────────────

describe('the view hides your hand and nothing else', () => {
  it('masks every one of your own cards, in every mode and at every table size', () => {
    for (const modeId of MODE_IDS) {
      for (const players of [2, 3, 4, 5]) {
        const { g } = playTo(modeId, players, 400 + players, 20);
        for (let seat = 0; seat < players; seat++) {
          const v = viewFor(g, seat);
          for (const p of g.hands[seat]) {
            expect(v.seen[p], `${modeId}/${players}p seat ${seat} can see its own card`).toBe(HIDDEN);
          }
          // Everything else it is entitled to see is intact.
          for (let s = 0; s < players; s++) {
            if (s === seat) continue;
            for (const p of g.hands[s]) expect(v.seen[p]).toBe(g.seen[p]);
          }
          expect(v.plumes).toEqual(g.plumes);
          expect(v.ash).toEqual(g.ash);
        }
      }
    }
  });

  it('does not let the bot mutate the real game through its view', () => {
    const { g } = playTo('vigil', 3, 77, 12);
    const before = JSON.stringify({ p: g.plumes, a: g.ash, k: g.known, h: g.hands });
    const v = viewFor(g, 0);
    v.plumes[0] = 5;
    v.ash.push(9);
    v.known[1][0].yes = 31;
    v.hands[1].push(999);
    expect(JSON.stringify({ p: g.plumes, a: g.ash, k: g.known, h: g.hands })).toBe(before);
  });
});

// ── 2. the structural guard ───────────────────────────────────────────────────────────────────────

describe('only a peer holding the deck may drive a bot', () => {
  it('throws rather than inventing an action when the caller cannot see a seat', () => {
    const { g } = playTo('vigil', 3, 88, 14);
    // A guest's game: its own hand is HIDDEN. It must not be able to build a view for anybody else.
    const guestSeat = 1;
    const guest = { ...g, seen: maskFor(g, guestSeat) } as Game;
    expect(() => viewFor(guest, 0)).toThrow(/only the peer holding the deck/);
    expect(() => viewFor(guest, 2)).toThrow(/only the peer holding the deck/);
    // Its own seat is fine — that is just the redaction it already has.
    expect(() => viewFor(guest, guestSeat)).not.toThrow();
  });

  it('lets the dealer drive every seat, which is the whole point of the asymmetry', () => {
    const { g } = playTo('prism', 4, 99, 16);
    for (let seat = 0; seat < 4; seat++) expect(() => viewFor(g, seat)).not.toThrow();
  });
});

// ── 3. the deep scan ──────────────────────────────────────────────────────────────────────────────

interface Found {
  path: string;
  nums: number[];
}

/**
 * Every array of numbers anywhere in the object, with the path it was found at. Recursive on
 * purpose: a leak two levels down inside `known` would be invisible to a check that only looked at
 * the top-level fields, and the top-level fields are the ones a reviewer would think to look at.
 */
function numericArrays(root: unknown): Found[] {
  const out: Found[] = [];
  const seen = new Set<object>();
  const walk = (node: unknown, path: string): void => {
    if (node === null || typeof node !== 'object') return;
    if (seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      if (node.length > 0 && node.every((x) => typeof x === 'number')) out.push({ path, nums: node as number[] });
      node.forEach((c, i) => walk(c, `${path}[${i}]`));
      return;
    }
    for (const [k, v] of Object.entries(node)) walk(v, path === '' ? k : `${path}.${k}`);
  };
  walk(root, '');
  return out;
}

/**
 * THE SCAN IS DIFFERENTIAL, NOT VALUE-MATCHING, AND THE FIRST VERSION WAS WRONG.
 *
 * The obvious scan asks "does any array in the view contain the seat's cards?" — and it cannot work
 * here, because a card VALUE repeats across the deck. Three Amber 1s exist, so `ash` legitimately
 * holds a copy of a card you are also holding; and a packed action is a small integer in the same
 * numeric range as a card code, so `log` collides too. Measured, that scan produced a false positive
 * on the very first honest seed it was given.
 *
 * So instead: build the view TWICE from the same public state, with the seat's own cards swapped for
 * different legal ones, and report any path whose numbers DIFFER. A field that changes when only
 * your own hidden cards changed is, by definition, carrying them. No thresholds, no coincidences,
 * and it reaches every depth of the object rather than the fields a reviewer thought to check.
 */
function differingPaths(a: unknown, b: unknown): string[] {
  const left = new Map(numericArrays(a).map((x) => [x.path, x.nums.join(',')]));
  const right = new Map(numericArrays(b).map((x) => [x.path, x.nums.join(',')]));
  const out: string[] = [];
  for (const [path, nums] of left) {
    if (right.get(path) !== nums) out.push(`${path} changed when only the seat's own cards changed`);
  }
  for (const path of right.keys()) if (!left.has(path)) out.push(`${path} appeared out of nowhere`);
  return out;
}

/** The same game with `seat`'s cards replaced by cards from the pile — legal, and different. */
function withSwappedHand(g: Game, order: number[], seat: number): Game {
  const swapped: Game = { ...g, seen: g.seen.slice() };
  const pile = order.slice(g.drawn);
  g.hands[seat].forEach((p, i) => {
    swapped.seen[p] = pile[i] ?? p + 1;
  });
  return swapped;
}

describe('nothing in the view carries the seat’s own cards', () => {
  it('at many seeds, modes, table sizes and points in a night', () => {
    let checked = 0;
    for (const modeId of MODE_IDS) {
      for (const players of [3, 5]) {
        for (const plies of [0, 9, 25, 44]) {
          const { g, order } = playTo(modeId, players, 1200 + plies, plies);
          if (g.over) continue;
          for (let seat = 0; seat < players; seat++) {
            const hits = differingPaths(viewFor(g, seat), viewFor(withSwappedHand(g, order, seat), seat));
            expect(hits, `${modeId}/${players}p seat ${seat} @ply ${plies}`).toEqual([]);
            checked++;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(20);
  });

  it('and the scan has teeth — a deliberately leaky view is caught', () => {
    const { g, order } = playTo('vigil', 3, 1313, 18);
    const hand = g.hands[0].map((p) => g.seen[p]);
    const clean = viewFor(g, 0);
    const cleanSwapped = viewFor(withSwappedHand(g, order, 0), 0);
    expect(differingPaths(clean, cleanSwapped)).toEqual([]);
    // The same pair of views, with the seat's own cards smuggled back in one level down. A leak
    // nested inside an object the scan was never told about must still be found.
    const leaky = { ...clean, notes: { cache: [...hand] } };
    const leakySwapped = { ...cleanSwapped, notes: { cache: [...hand].map((c) => c + 1) } };
    expect(differingPaths(leaky, leakySwapped).length).toBeGreaterThan(0);
    expect(differingPaths(leaky, leakySwapped)[0]).toMatch(/notes\.cache/);
  });

  it('the scan walks a real object rather than finding nothing to look at', () => {
    const { g } = playTo('onyx', 4, 1414, 20);
    const paths = numericArrays(viewFor(g, 1)).map((x) => x.path);
    expect(paths.length).toBeGreaterThan(10);
    // The fields that would actually carry a leak are among the ones it reaches.
    expect(paths.some((p) => p.startsWith('hands'))).toBe(true);
    expect(paths.some((p) => p === 'plumes')).toBe(true);
    expect(paths.some((p) => p === 'ash' || p === 'log')).toBe(true);
  });
});

// ── 4. the hand swap ──────────────────────────────────────────────────────────────────────────────

describe('the decision does not move when the seat’s own cards change', () => {
  /**
   * The layer that catches a CONDITIONAL peek. A bot that reads its own hand only when it happens to
   * hold a 5 passes every structural check above; it only shows up when you change the hand and
   * watch the answer change with it.
   *
   * The swap is done UPSTREAM of `viewFor`, on the real game, so it does not depend on any argument
   * about the view being invariant by construction — if it is, this passes trivially, and if it ever
   * stops being, this is the test that says so.
   */
  it('across every tier, mode and table size', () => {
    let checked = 0;
    for (const modeId of MODE_IDS) {
      for (const players of [2, 3, 4]) {
        for (const tierId of TIER_IDS) {
          const tier = tierOf(tierId);
          const { g, order } = playTo(modeId, players, 2200 + players, 22);
          if (g.over) continue;
          const seat = g.turn;
          const real = decide(viewFor(g, seat), seat, tier);

          // Swap this seat's cards for different legal ones: the cards still sitting in the pile.
          const swapped: Game = { ...g, seen: g.seen.slice(), hands: g.hands.map((h) => [...h]) };
          const pile = order.slice(g.drawn);
          expect(pile.length).toBeGreaterThan(g.hands[seat].length);
          g.hands[seat].forEach((p, i) => {
            swapped.seen[p] = pile[i];
          });
          const after = decide(viewFor(swapped, seat), seat, tier);
          expect(after.action, `${modeId}/${players}p/${tierId}: the bot changed its mind`).toBe(real.action);
          expect(after.why).toBe(real.why);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(15);
  });

  it('and the RENDERER does not move either — a leak that reaches the screen never touches the bot', () => {
    const { g, order } = playTo('prism', 4, 3300, 20);
    const seat = 0;
    const before = JSON.stringify(handView(viewFor(g, seat), seat));
    const swapped: Game = { ...g, seen: g.seen.slice() };
    const pile = order.slice(g.drawn);
    g.hands[seat].forEach((p, i) => {
      swapped.seen[p] = pile[i];
    });
    expect(JSON.stringify(handView(viewFor(swapped, seat), seat))).toBe(before);
  });

  it('but the bot IS sensitive to what it can legitimately see', () => {
    // The mirror image, and the control for the two tests above: change a card the seat is ALLOWED
    // to see and the decision must be free to change. If it never does, the swap test is passing
    // because the bot ignores everything, not because it ignores the right thing.
    let moved = 0;
    for (let seed = 0; seed < 24; seed++) {
      const { g, order } = playTo('vigil', 3, 5000 + seed, 16);
      if (g.over) continue;
      const seat = g.turn;
      const other = (seat + 1) % 3;
      const base = decide(viewFor(g, seat), seat, tierOf('sharp')).action;
      const swapped: Game = { ...g, seen: g.seen.slice() };
      const pile = order.slice(g.drawn);
      g.hands[other].forEach((p, i) => {
        swapped.seen[p] = pile[i];
      });
      if (decide(viewFor(swapped, seat), seat, tierOf('sharp')).action !== base) moved++;
    }
    expect(moved, 'the bot never reacted to a teammate’s hand changing').toBeGreaterThan(4);
  });
});
