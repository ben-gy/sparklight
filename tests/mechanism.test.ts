// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Ben Richardson
//
// mechanism.test.ts — does the audit in helpers/audit.ts actually SEE anything?
//
// An all-zero violation report is the most comfortable output in the whole suite and it is worth
// nothing on its own: an audit that walks the wrong array, or that re-derives a rule by calling the
// same function the game calls, prints exactly the same zeroes forever. Scrapwall's difficulty sim
// was green on a build whose turrets could not shoot half the horde.
//
// So every counter here is shown to go RED against a deliberately corrupted event stream, and the
// corruptions are the mutations a real bug would produce: a hint one slot out, a raise adjudicated
// the wrong way, a card played from a slot that never held it, a seat acting out of turn.

import { describe, expect, it } from 'vitest';
import { DEFAULT_TIER, decide, tierOf, viewFor } from '../src/bot';
import { MODE_IDS } from '../src/modes';
import type { Ev, Game } from '../src/game';
import { auditGame, violations, type AuditInput, type Sixth } from './helpers/audit';
import { runNight, type Policy } from './helpers/sim';

const botPolicy: Policy = (g: Game, seat: number) =>
  decide(viewFor(g, seat), seat, tierOf(DEFAULT_TIER)).action;

const sixthOf = (modeId: string): Sixth => (modeId === 'vigil' ? null : modeId === 'onyx' ? 'onyx' : 'prism');

/** One clean night, plus everything the audit needs to re-derive it. */
function night(modeId = 'vigil', players = 3, seed = 4242): AuditInput & { events: Ev[] } {
  const r = runNight({ modeId, players, seed, policy: botPolicy });
  const deckSize = modeId === 'vigil' ? 50 : modeId === 'onyx' ? 55 : 60;
  return {
    events: r.events,
    truth: r.truth,
    players,
    first: ((seed % players) + players) % players,
    sixth: sixthOf(modeId),
    deckSize,
  };
}

const clone = (evs: Ev[]): Ev[] => evs.map((e) => ({ ...e, ...('slots' in e ? { slots: [...e.slots] } : {}) }) as Ev);
const total = (r: Record<string, number>): number => Object.values(r).reduce((a, b) => a + b, 0);

describe('the audit is clean on an honest night', () => {
  it('across every mode and table size, and it did look at something', () => {
    for (const modeId of MODE_IDS) {
      for (const players of [2, 3, 4, 5]) {
        const input = night(modeId, players, 900 + players);
        const r = auditGame(input);
        expect({ modeId, players, ...violations(r) }).toEqual({
          modeId,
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
        });
        expect(r.hintsSeen).toBeGreaterThan(5);
        expect(r.actionsSeen).toBeGreaterThan(20);
      }
    }
  });
});

describe('the audit goes red when the mechanism is broken', () => {
  /**
   * THE ONE THAT MATTERS MOST. A hint that names the wrong slots is invisible to every other gate in
   * this repository: the game still runs, the crew still scores, the difficulty curve still looks
   * like a curve — they just do worse, which is indistinguishable from the game being hard. This is
   * the mutation the whole file exists for.
   */
  it('catches a hint that names one slot too many', () => {
    const input = night();
    const events = clone(input.events);
    const hint = events.find((e) => e.k === 'point') as Extract<Ev, { k: 'point' }>;
    const missing = [0, 1, 2, 3, 4].find((i) => !hint.slots.includes(i))!;
    hint.slots.push(missing);
    const r = auditGame({ ...input, events });
    expect(r.untruthfulHints).toBeGreaterThan(0);
    expect(r.notes[0]).toMatch(/named slots/);
  });

  it('catches a hint that misses a card it should have touched', () => {
    const input = night();
    const events = clone(input.events);
    const hint = events.find((e) => e.k === 'point' && e.slots.length > 1) as Extract<Ev, { k: 'point' }>;
    hint.slots.pop();
    expect(auditGame({ ...input, events }).untruthfulHints).toBeGreaterThan(0);
  });

  it('catches a hint shifted one slot along, which is what an off-by-one really looks like', () => {
    const input = night();
    const events = clone(input.events);
    let touched = 0;
    for (const e of events) {
      if (e.k === 'point') {
        e.slots = e.slots.map((i) => (i + 1) % 4);
        touched++;
      }
    }
    expect(touched).toBeGreaterThan(3);
    expect(auditGame({ ...input, events }).untruthfulHints).toBeGreaterThan(0);
  });

  it('catches a raise adjudicated the wrong way', () => {
    const input = night();
    const events = clone(input.events);
    const raise = events.find((e) => e.k === 'raise') as Extract<Ev, { k: 'raise' }>;
    raise.ok = !raise.ok;
    expect(auditGame({ ...input, events }).misjudgedRaises).toBeGreaterThan(0);
  });

  it('catches a card played out of a slot that never held it', () => {
    const input = night();
    const events = clone(input.events);
    const raise = events.find((e) => e.k === 'raise') as Extract<Ev, { k: 'raise' }>;
    raise.card = raise.card === 9 ? 17 : 9;
    expect(auditGame({ ...input, events }).phantomCards).toBeGreaterThan(0);
  });

  it('catches a seat acting when it was not its turn', () => {
    const input = night();
    const events = clone(input.events);
    const hint = events.find((e) => e.k === 'point') as Extract<Ev, { k: 'point' }>;
    hint.seat = (hint.seat + 1) % input.players;
    expect(auditGame({ ...input, events }).outOfTurn).toBeGreaterThan(0);
  });

  it('catches a reported score that the plumes do not support', () => {
    const input = night();
    const events = clone(input.events);
    const end = events.find((e) => e.k === 'end') as Extract<Ev, { k: 'end' }>;
    end.score += 3;
    expect(auditGame({ ...input, events }).wrongScore).toBeGreaterThan(0);
  });

  it('catches a night that ends for a reason that is not true', () => {
    const input = night();
    const events = clone(input.events);
    const end = events.find((e) => e.k === 'end') as Extract<Ev, { k: 'end' }>;
    end.reason = end.reason === 'haze' ? 'perfect' : 'haze';
    expect(auditGame({ ...input, events }).badEndings).toBeGreaterThan(0);
  });

  /**
   * The counter that could not fire.
   *
   * `hazeFaults` originally compared the audit's own `failedRaises` against the audit's own `haze`,
   * both incremented on the same line — `x !== x`, green for ever, against any build however broken.
   * It was found by adversarially reviewing the AUDIT rather than the game, which is the only way
   * that class of bug is ever found. This test is what stops it coming back.
   */
  it('catches a haze count that does not match the failed raises', () => {
    const input = night();
    const events = clone(input.events);
    const end = events.find((e) => e.k === 'end') as Extract<Ev, { k: 'end' }>;
    end.haze = end.haze + 1;
    expect(auditGame({ ...input, events }).hazeFaults).toBeGreaterThan(0);
  });

  it('catches a spark pool that the actions do not account for', () => {
    const input = night();
    const events = clone(input.events);
    const end = events.find((e) => e.k === 'end') as Extract<Ev, { k: 'end' }>;
    end.sparks = (end.sparks + 3) % 9;
    expect(auditGame({ ...input, events }).sparkFaults).toBeGreaterThan(0);
  });

  it('catches a deck built with the wrong number of copies', () => {
    const input = night();
    const truth = [...input.truth];
    // Swap a card for a second copy of another, so some rank now has one too many.
    truth[truth.length - 1] = truth[0];
    expect(auditGame({ ...input, truth }).duplicateCards).toBeGreaterThan(0);
  });

  it('catches an Onyx deck audited as if its sixth suit had spare copies', () => {
    const input = night('onyx', 3, 808);
    expect(auditGame(input).duplicateCards).toBe(0);
    // Told the sixth suit is Prism, the singleton ranks look one copy short of the rules.
    expect(auditGame({ ...input, sixth: 'prism' }).duplicateCards).toBeGreaterThan(0);
  });

  it('catches a night that simply stops', () => {
    const input = night();
    const events = clone(input.events).filter((e) => e.k !== 'end');
    expect(auditGame({ ...input, events }).badEndings).toBeGreaterThan(0);
  });

  it('catches the same card leaving the deck twice', () => {
    const input = night();
    const events = clone(input.events);
    const draws = events.filter((e) => e.k === 'draw') as Array<Extract<Ev, { k: 'draw' }>>;
    draws[draws.length - 1].pos = draws[0].pos;
    expect(auditGame({ ...input, events }).duplicateCards).toBeGreaterThan(0);
  });

  /**
   * And the mode has to be part of what the audit knows, or Prism is unaudited: a colour hint there
   * touches the wild suit too, and an auditor that does not know it would call every truthful Prism
   * hint a lie. Running a real Prism night through an auditor told 'vigil' must go red — if it does
   * not, the wild rule is not being checked at all.
   */
  it('is actually reading the mode, not assuming five plain suits', () => {
    const input = night('prism', 3, 606);
    expect(total(violations(auditGame(input)))).toBe(0);
    const blind = auditGame({ ...input, sixth: null });
    expect(blind.untruthfulHints).toBeGreaterThan(0);
  });
});
