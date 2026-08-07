// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Ben Richardson
//
// balance.test.ts — principle #18, in its CO-OP form.
//
// There is no seat to be unfair to here and no leader to snowball, so the thing that has to be
// measured is the DIFFICULTY CURVE: does a night of Sparklight land somewhere interesting, or is it
// either a formality or a wall? And, just as important, is the crew you play with solo actually
// good — because a weak bot in a deduction co-op does not make the game harder, it makes it random,
// and that is the single most likely way this game fails.
//
// Every number below came out of running this file, not out of an argument.

import { describe, expect, it } from 'vitest';
import type { Rng } from '@ben-gy/game-engine/rng';
import { DEFAULT_TIER, TIERS, decide, tierOf, viewFor } from '../src/bot';
import { MODE_IDS, modeOf, perfectScore } from '../src/modes';
import { legalActions, type Game } from '../src/game';
import { seedsFrom, summarise, sweep, type Policy } from './helpers/sim';
import { violations } from './helpers/audit';

const N = 120;

const botPolicy = (tierId: string): Policy => {
  const tier = tierOf(tierId);
  return (g: Game, seat: number) => decide(viewFor(g, seat), seat, tier).action;
};

/**
 * THE CONTROL ARM. A crew that takes a legal action at random. It has to stay genuinely disabled —
 * it never calls `decide`, never reads the convention, and gets the same redacted view the bot does
 * so the comparison is about judgement rather than about information.
 */
const randomPolicy: Policy = (g: Game, seat: number, rng: Rng) => {
  const view = viewFor(g, seat);
  const acts = legalActions(view, seat);
  return acts[Math.floor(rng() * acts.length)] ?? acts[0];
};

describe('the difficulty curve', () => {
  for (const modeId of MODE_IDS) {
    for (const players of [2, 3, 4]) {
      it(`${modeId} at ${players} players lands somewhere worth playing`, () => {
        const runs = sweep({
          modeId,
          players,
          policy: botPolicy(DEFAULT_TIER),
          seeds: seedsFrom(1000 + players, N),
        });
        const top = perfectScore(modeOf(modeId));
        const s = summarise(runs, top);
        const pct = s.mean / top;

        // A night has to be worth having played. Measured with the shipped Sharp crew this band is
        // 64%-79%; the bounds are set wide enough that a real change shows up rather than a
        // rounding one. Before the bot trusted its hints it sat at 13%-33%, which is what the low
        // bound is really guarding against.
        expect(pct).toBeGreaterThan(0.55);
        expect(pct).toBeLessThan(0.95);
        // Perfect has to be possible and rare — it is the thing a crew is chasing, not the default.
        expect(s.perfectRate).toBeLessThan(0.25);
        // And a wipeout has to be uncommon, or the game is punishing rather than tense. Measured 0-3%.
        expect(s.washoutRate).toBeLessThan(0.1);
        // Every night terminates, and none of them drag.
        expect(runs.every((r) => r.reason !== 'stalled')).toBe(true);
        expect(s.meanTurns).toBeLessThan(120);
      });
    }
  }

  /**
   * What the table size actually changes — and it took three attempts to stop asserting a hunch.
   *
   * Attempt one said "a bigger table scores lower", because each hand sees a smaller share of the
   * deck. Attempt two said "the tenth percentile is much worse at two players". Both were guesses,
   * and both went red on numbers that were simply not the shape I had imagined. So this was
   * MEASURED first, at n=200, across two independent seed families (77 and 314159):
   *
   *     players   mean            sd             capped plumes
   *     2         18.84 / 18.54   2.94 / 3.30    1.74 / 1.74
   *     3         19.98 / 19.96   2.54 / 2.18    0.52 / 0.49
   *     4         19.70 / 19.43   2.18 / 2.18    0.54 / 0.56
   *     5         18.46 / 18.41   1.83 / 1.65    0.38 / 0.40
   *
   * Three things replicate almost exactly across both families, and they are what this asserts:
   * the spread NARROWS as the table grows; a two-player crew loses roughly three and a half times
   * as many plumes to cards it can never get back; and the mean traces an inverted U with its peak
   * at three, rather than the monotonic slide I expected. Two players is the volatile game and five
   * is the grind — which is a real thing to be choosing between, and not the thing I assumed.
   */
  it('changes the SHAPE of a night as the table grows, in the way it actually does', () => {
    const at = (players: number) => {
      const runs = sweep({ modeId: 'vigil', players, policy: botPolicy(DEFAULT_TIER), seeds: seedsFrom(77, N) });
      const s = summarise(runs, perfectScore(modeOf('vigil')));
      return {
        mean: s.mean,
        sd: Math.sqrt(runs.reduce((a, r) => a + (r.score - s.mean) ** 2, 0) / runs.length),
        capped: runs.reduce((a, r) => a + r.cappedPlumes, 0) / runs.length,
      };
    };
    const two = at(2);
    const three = at(3);
    const five = at(5);

    // Two players is the volatile game; five is the steady one.
    expect(two.sd).toBeGreaterThan(five.sd * 1.3);
    // And a small crew loses cards it can never get back, several times as often.
    expect(two.capped).toBeGreaterThan(five.capped * 2.2);
    // The mean peaks in the middle rather than sliding — enough hands to see the deck, few enough
    // that a spark still reaches everybody before their turn comes round.
    expect(three.mean).toBeGreaterThan(two.mean + 0.5);
    expect(three.mean).toBeGreaterThan(five.mean + 0.5);
  });

  /**
   * The mode gate, and it is deliberately NOT "the three means differ".
   *
   * The first version of this test asserted that Prism and Onyx are both harder than Vigil, because
   * that is what the design said. Measured, it was half wrong: Prism lands within a point of Vigil
   * as a PERCENTAGE, because its sixth suit adds ten cards to the pile as well as five points to
   * chase, and the extra turns pay for the extra ambiguity. Asserting the ordering I expected would
   * have been asserting my own hunch.
   *
   * So this measures the MECHANISM instead: a plume is capped when every copy of some rank above it
   * has burned, which is the thing a mode is supposed to change. Onyx exists to make that happen —
   * six of its cards are irreplaceable — and if it does not, the sixth suit is decoration with a
   * different name.
   */
  it('each mode changes the game in the way it claims to', () => {
    const measure = (modeId: string) => {
      const runs = sweep({ modeId, players: 3, policy: botPolicy(DEFAULT_TIER), seeds: seedsFrom(555, N) });
      const top = perfectScore(modeOf(modeId));
      const suits = top / 5;
      return {
        pct: summarise(runs, top).mean / top,
        cappedPerSuit: runs.reduce((a, r) => a + r.cappedPlumes, 0) / runs.length / suits,
      };
    };
    const vigil = measure('vigil');
    const prism = measure('prism');
    const onyx = measure('onyx');

    // Onyx is the hard one, and it is hard for its stated reason: cards you can never get back.
    expect(onyx.pct).toBeLessThan(vigil.pct - 0.03);
    expect(onyx.cappedPerSuit).toBeGreaterThan(vigil.cappedPerSuit * 1.8);
    // Prism's sixth suit also costs the crew cards it cannot replace — a Prism 5 is as unique as
    // any other — but less severely than Onyx, where every rank is.
    expect(prism.cappedPerSuit).toBeGreaterThan(vigil.cappedPerSuit * 1.3);
    expect(onyx.cappedPerSuit).toBeGreaterThan(prism.cappedPerSuit);
  });
});

describe('the crew you play with', () => {
  it('is decisively better than taking a legal action at random', () => {
    const seeds = seedsFrom(2024, N);
    const top = perfectScore(modeOf('vigil'));
    const bot = summarise(sweep({ modeId: 'vigil', players: 3, policy: botPolicy('sharp'), seeds }), top);
    const control = summarise(sweep({ modeId: 'vigil', players: 3, policy: randomPolicy, seeds }), top);
    // If this gap ever narrows, the bot has stopped following the convention and the solo game has
    // quietly become a slot machine.
    expect(bot.mean).toBeGreaterThan(control.mean * 2.5);
    expect(control.perfectRate).toBe(0);
  });

  it('has three tiers that are actually different to play with', () => {
    const seeds = seedsFrom(4242, N);
    const top = perfectScore(modeOf('vigil'));
    const means = ['steady', 'sharp', 'uncanny'].map(
      (t) => summarise(sweep({ modeId: 'vigil', players: 3, policy: botPolicy(t), seeds }), top).mean,
    );
    expect(means[1]).toBeGreaterThan(means[0]);
    expect(means[2]).toBeGreaterThanOrEqual(means[1] - 0.4);
    // A tier that moves the mean by a fraction of a point is a slider nobody can feel.
    expect(means[1] - means[0]).toBeGreaterThan(0.8);
  });

  it('rejects an unknown tier off the wire rather than running with undefined fields', () => {
    for (const junk of ['constructor', '__proto__', '', null, undefined, 'legendary']) {
      expect(TIERS[tierOf(junk as string).id]).toBeDefined();
    }
  });
});

describe('every night the sim played obeyed the rules', () => {
  it('across all three modes and every table size, at zero tolerance', () => {
    for (const modeId of MODE_IDS) {
      for (const players of [2, 3, 4, 5]) {
        const runs = sweep({
          modeId,
          players,
          policy: botPolicy(DEFAULT_TIER),
          seeds: seedsFrom(9000 + players * 13, 30),
        });
        const total = runs.reduce(
          (acc, r) => {
            for (const [k, v] of Object.entries(violations(r.audit))) acc[k] = (acc[k] ?? 0) + v;
            return acc;
          },
          {} as Record<string, number>,
        );
        const notes = runs.flatMap((r) => r.audit.notes).slice(0, 4);
        expect({ mode: modeId, players, ...total, notes }).toEqual({
          mode: modeId,
          players,
          untruthfulHints: 0,
          voidHints: 0,
          phantomCards: 0,
          duplicateCards: 0,
          misjudgedRaises: 0,
          sparkFaults: 0,
          hazeFaults: 0,
          outOfTurn: 0,
          badEndings: 0,
          wrongScore: 0,
          notes: [],
        });
        // A zero report from an audit that never looked at anything is not a pass.
        expect(runs.reduce((a, r) => a + r.audit.hintsSeen, 0)).toBeGreaterThan(100);
        expect(runs.reduce((a, r) => a + r.audit.actionsSeen, 0)).toBeGreaterThan(600);
      }
    }
  });
});
