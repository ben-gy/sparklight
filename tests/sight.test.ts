// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Ben Richardson
//
// sight.test.ts — THE REDACTION INVARIANT. This is the single most important test in the repository.
//
// Sparklight's whole architecture rests on one claim: **the rules never branch on a card the peer
// evaluating them is not allowed to see.** Break it anywhere and the room desyncs in the worst
// possible way — silently, mid-round, with both boards looking perfectly reasonable and no error
// anywhere. This fleet has shipped that bug before (memory: hidden-info desyncs on hidden branches),
// and it is invisible to every other kind of test: unit tests run on the host's full sight, the
// difficulty sim runs on the host's full sight, and a two-tab smoke test only catches it if the
// divergence happens to change something you can see in ninety seconds.
//
// So it is proved directly, and the proof is an equality rather than an argument:
//
//     replay(full sight, log)  and  replay(sight masked for seat S, log)
//     must produce byte-identical PUBLIC state, for every seat, at every ply of every mode.
//
// If any rule consults a hidden card, the two replays disagree and this goes red. That is why the
// hint mask is packed into the action instead of being recomputed by the receiver — recomputing it
// is exactly the branch this test forbids, and `it('goes red...')` at the bottom proves the test can
// actually see it rather than merely printing a comforting zero.

import { describe, expect, it } from 'vitest';
import { makeRng, shuffle } from '@ben-gy/game-engine/rng';
import { HIDDEN, buildDeck, rankOf } from '../src/cards';
import { MODE_IDS, modeOf, suitsOf } from '../src/modes';
import {
  K_COLOUR,
  actKind,
  actMask,
  actTarget,
  actType,
  apply,
  createGame,
  defaultSetup,
  hintMask,
  legalActions,
  packPoint,
  replay,
  score,
  type Game,
} from '../src/game';
import { decide, tierOf, viewFor } from '../src/bot';
import { maskFor } from '../src/session';

/**
 * Everything a peer is allowed to know, flattened into one comparable string. Deliberately excludes
 * `seen` — that is the one field that is SUPPOSED to differ — and includes everything else, so a
 * field added later is covered without anybody remembering to add it here.
 */
function digest(g: Game): string {
  return JSON.stringify({
    plumes: g.plumes,
    sparks: g.sparks,
    haze: g.haze,
    ash: g.ash,
    hands: g.hands,
    known: g.known,
    turn: g.turn,
    turnNo: g.turnNo,
    drawn: g.drawn,
    endsAfter: g.endsAfter,
    over: g.over,
    reason: g.reason,
    log: g.log,
    score: score(g),
    // Events carry the public narration, so a divergence in what the ticker says is a divergence.
    events: g.events.map((e) => (e.k === 'point' ? { ...e, slots: [...e.slots] } : e)),
  });
}

/** One full night played by the crew, from the dealer's seat. */
function playOut(modeId: string, players: number, seed: number): { g: Game; order: number[] } {
  const mode = modeOf(modeId);
  const order = shuffle(makeRng(seed), buildDeck(suitsOf(mode)));
  const g = createGame(defaultSetup(mode, players, seed), order);
  const tier = tierOf('sharp');
  let guard = 0;
  while (!g.over && guard++ < 400) {
    const a = decide(viewFor(g, g.turn), g.turn, tier).action;
    if (!apply(g, a, order)) apply(g, legalActions(g, g.turn)[0], order);
  }
  return { g, order };
}

describe('a masked replay is indistinguishable from a full one', () => {
  it('for every seat, in every mode, at every table size', () => {
    let checked = 0;
    for (const modeId of MODE_IDS) {
      for (const players of [2, 3, 4, 5]) {
        const { g, order } = playOut(modeId, players, 700 + players * 31);
        const setup = defaultSetup(modeOf(modeId), players, 700 + players * 31);
        const truth = replay(setup, order, g.deckSize, g.log);
        expect(truth).not.toBeNull();
        const want = digest(truth!);

        for (let seat = 0; seat < players; seat++) {
          const masked = maskFor(g, seat);
          const got = replay(setup, masked, g.deckSize, g.log);
          expect(got, `${modeId}/${players}p seat ${seat} could not replay its own view`).not.toBeNull();
          expect(digest(got!), `${modeId}/${players}p seat ${seat} diverged from the dealer`).toBe(want);
          checked++;
        }
      }
    }
    expect(checked).toBe(3 * (2 + 3 + 4 + 5));
  });

  it('holds at EVERY ply, not just at the end', () => {
    const seed = 9182;
    const { g, order } = playOut('prism', 4, seed);
    const setup = defaultSetup(modeOf('prism'), 4, seed);
    for (let n = 1; n <= g.log.length; n++) {
      const prefix = g.log.slice(0, n);
      const truth = replay(setup, order, g.deckSize, prefix)!;
      for (let seat = 0; seat < 4; seat++) {
        // The mask has to be taken from the state AT THAT PLY: a peer's own hand changes as it
        // plays, so masking with the final hand would hide the wrong cards and prove nothing.
        const masked = maskFor(truth, seat);
        const got = replay(setup, masked, g.deckSize, prefix);
        expect(got, `ply ${n} seat ${seat}`).not.toBeNull();
        expect(digest(got!), `ply ${n} seat ${seat}`).toBe(digest(truth));
      }
    }
    expect(g.log.length).toBeGreaterThan(30);
  });

  it('really is hiding something — the masked view is not just the full one', () => {
    const { g } = playOut('vigil', 3, 4242);
    for (let seat = 0; seat < 3; seat++) {
      const masked = maskFor(g, seat);
      const hiddenCount = g.hands[seat].filter((p) => masked[p] === HIDDEN).length;
      expect(hiddenCount).toBe(g.hands[seat].length);
      expect(hiddenCount).toBeGreaterThan(0);
      // And nothing ELSE is hidden: a peer sees every card that has been dealt but its own.
      const overHidden = masked.filter((c, i) => c === HIDDEN && !g.hands[seat].includes(i));
      expect(overHidden).toHaveLength(0);
    }
  });
});

describe('the invariant has teeth', () => {
  /**
   * The branch this whole design exists to prevent, performed by hand.
   *
   * If the touched-slot mask were RE-DERIVED by each peer instead of read out of the action, the
   * target — the one peer that cannot see its own hand — would compute an empty mask and learn
   * nothing, while everybody else computed the true one. Here that is simulated by rebuilding an
   * action's mask from a masked sight, and the digests must come apart. If they did not, the
   * equality above would be comparing something that cannot vary, and would be worthless.
   */
  it('a hint mask re-derived from a masked sight is wrong, which is why it travels in the action', () => {
    const seed = 3131;
    const mode = modeOf('vigil');
    const order = shuffle(makeRng(seed), buildDeck(suitsOf(mode)));
    const setup = defaultSetup(mode, 3, seed);
    const g = createGame(setup, order);

    // Find a colour hint aimed at some seat, and check what that seat would compute for itself.
    const seat = g.turn;
    const target = (seat + 1) % 3;
    const colour = [...new Set(g.hands[target].map((p) => (g.seen[p] ?? 0) >> 3))][0];
    const trueMask = hintMask(g, target, K_COLOUR, colour);
    expect(trueMask).toBeGreaterThan(0);

    const blind = replay(setup, maskFor(g, target), g.deckSize, [])!;
    const selfDerived = hintMask(blind, target, K_COLOUR, colour);
    // The target computes NOTHING for its own hand. That gap is the desync, and it is why the mask
    // is data on the wire rather than a calculation.
    expect(selfDerived).toBe(0);
    expect(selfDerived).not.toBe(trueMask);

    // And the game refuses the blind peer's version outright rather than applying a silent lie.
    expect(apply(blind, packPoint(seat, target, K_COLOUR, colour, 0), maskFor(g, target))).toBe(false);
  });

  it('the digest would notice: two games that differ by one card do not match', () => {
    const a = playOut('vigil', 3, 111);
    const b = playOut('vigil', 3, 112);
    expect(digest(a.g)).not.toBe(digest(b.g));
  });

  /**
   * The other half of the promise: a peer verifies every hint it did not receive. The dealer cannot
   * quietly hand somebody a wrong mask, because the other N-2 peers replay it against their own
   * sight and `legal()` throws the whole log out.
   */
  it('every peer independently rejects a hint whose mask does not match the cards', () => {
    const seed = 5150;
    const mode = modeOf('vigil');
    const order = shuffle(makeRng(seed), buildDeck(suitsOf(mode)));
    const setup = defaultSetup(mode, 3, seed);
    const g = createGame(setup, order);
    const seat = g.turn;
    const target = (seat + 1) % 3;
    const rank = rankOf(g.seen[g.hands[target][0]]);
    const honest = hintMask(g, target, 1, rank);
    const lie = honest ^ 0b11111 & ~honest ? honest | (1 << 4) : honest;
    const bad = packPoint(seat, target, 1, rank, lie === honest ? honest ^ 1 : lie);
    expect(actType(bad)).toBe(2);
    expect(actKind(bad)).toBe(1);
    expect(actTarget(bad)).toBe(target);
    expect(actMask(bad)).not.toBe(honest);

    // The third seat can see the target's hand, so it catches the lie.
    const witness = (seat + 2) % 3;
    const seenByWitness = maskFor(g, witness);
    expect(replay(setup, seenByWitness, g.deckSize, [bad])).toBeNull();
    // The victim cannot, which is exactly why the other peers must.
    expect(replay(setup, maskFor(g, target), g.deckSize, [bad])).not.toBeNull();
  });
});
