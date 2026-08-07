// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Ben Richardson
//
// sim.ts — run whole nights of Sparklight, deterministically, so balance.test.ts and mechanism.test.ts
// can assert on a few hundred of them.
//
// The policy is a parameter, which is the point: the same harness runs the SHIPPED bot, a deliberately
// stupid control arm, and a deliberately broken arm used to prove the audit has teeth. A sim that can
// only run the thing it is testing cannot tell you whether the number it printed is good.

import { makeRng, shuffle, type Rng } from '@ben-gy/game-engine/rng';
import { buildDeck } from '../../src/cards';
import { modeOf, suitsOf, type Mode } from '../../src/modes';
import {
  apply,
  createGame,
  defaultSetup,
  legalActions,
  score,
  type Ev,
  type Game,
} from '../../src/game';
import { auditGame, type AuditReport, type Sixth } from './audit';

/** A policy sees the seat's own redacted view and returns one packed action. */
export type Policy = (g: Game, seat: number, rng: Rng) => number;

export interface RunResult {
  score: number;
  perfect: boolean;
  reason: string;
  haze: number;
  turns: number;
  events: Ev[];
  truth: number[];
  audit: AuditReport;
  /** Per-seat contribution, the same numbers the results screen shows. */
  raised: number[];
  hints: number[];
  doused: number[];
  /**
   * Plumes that can never be finished because every copy of some rank above them has burned. This is
   * the number that says WHY a mode is hard rather than just that it is: Onyx exists to make this go
   * up, and if it does not, the sixth suit is decoration.
   */
  cappedPlumes: number;
}

export interface RunOpts {
  modeId: string;
  players: number;
  seed: number;
  policy: Policy;
  /** A per-seat override, for measuring one strong bot among weak ones (or the reverse). */
  policyFor?: (seat: number) => Policy;
  maxTurns?: number;
}

const sixthOf = (mode: Mode): Sixth =>
  mode.sixth === null ? null : mode.sixth.singleton ? 'onyx' : 'prism';

export function runNight(opts: RunOpts): RunResult {
  const mode = modeOf(opts.modeId);
  const rng = makeRng(opts.seed * 2654435761);
  const order = shuffle(makeRng(opts.seed), buildDeck(suitsOf(mode)));
  const setup = defaultSetup(mode, opts.players, opts.seed);
  const g = createGame(setup, order);
  const maxTurns = opts.maxTurns ?? 600;

  const raised = Array.from({ length: opts.players }, () => 0);
  const hints = Array.from({ length: opts.players }, () => 0);
  const doused = Array.from({ length: opts.players }, () => 0);

  let guard = 0;
  while (!g.over && guard++ < maxTurns) {
    const seat = g.turn;
    const policy = opts.policyFor ? opts.policyFor(seat) : opts.policy;
    const a = policy(g, seat, rng);
    const before = g.events.length;
    if (!apply(g, a, order)) {
      // A policy that proposes an illegal action is a bug in the policy, not a stalemate. Fall back
      // so the run still terminates, and let the audit's outOfTurn/phantom counters catch anything
      // that actually reached the game.
      const fallback = legalActions(g, seat);
      if (fallback.length === 0) break;
      apply(g, fallback[0], order);
    }
    for (const e of g.events.slice(before)) {
      if (e.k === 'raise') raised[e.seat] += e.ok ? 1 : 0;
      else if (e.k === 'point') hints[e.seat]++;
      else if (e.k === 'douse') doused[e.seat]++;
    }
  }

  // Re-derived here from the ash rather than read off the game, so it measures the deck rather than
  // the renderer's opinion of it.
  const burned = new Map<number, number>();
  for (const c of g.ash) burned.set(c, (burned.get(c) ?? 0) + 1);
  let cappedPlumes = 0;
  for (const s of suitsOf(mode)) {
    for (let r = g.plumes[s.id] + 1; r <= 5; r++) {
      const copies = s.singleton ? 1 : [0, 3, 2, 2, 2, 1][r];
      if ((burned.get(s.id * 8 + r) ?? 0) >= copies) {
        cappedPlumes++;
        break;
      }
    }
  }

  return {
    score: score(g),
    cappedPlumes,
    perfect: g.reason === 'perfect',
    reason: g.reason ?? 'stalled',
    haze: g.haze,
    turns: g.turnNo,
    events: g.events,
    truth: order,
    raised,
    hints,
    doused,
    audit: auditGame({
      events: g.events,
      truth: order,
      players: opts.players,
      first: setup.first,
      sixth: sixthOf(mode),
      // Restated from the rules, NOT read off the game. `g.deckSize` would make the audit inherit
      // whatever deck the game happened to build, which is the tautology this file exists to avoid.
      deckSize: opts.modeId === 'vigil' ? 50 : opts.modeId === 'onyx' ? 55 : 60,
      label: `${opts.modeId}/${opts.players}p/seed${opts.seed}`,
    }),
  };
}

export interface Summary {
  n: number;
  mean: number;
  median: number;
  min: number;
  max: number;
  perfectRate: number;
  /** Nights that ended on the third haze rather than running the deck out. */
  hazeOutRate: number;
  meanTurns: number;
  /** Fraction of nights scoring below a quarter of the perfect score — a run that felt pointless. */
  washoutRate: number;
}

export function summarise(runs: RunResult[], perfectScore: number): Summary {
  const s = runs.map((r) => r.score).sort((a, b) => a - b);
  const sum = s.reduce((a, b) => a + b, 0);
  return {
    n: runs.length,
    mean: sum / runs.length,
    median: s[Math.floor(s.length / 2)],
    min: s[0],
    max: s[s.length - 1],
    perfectRate: runs.filter((r) => r.perfect).length / runs.length,
    hazeOutRate: runs.filter((r) => r.reason === 'haze').length / runs.length,
    meanTurns: runs.reduce((a, r) => a + r.turns, 0) / runs.length,
    washoutRate: runs.filter((r) => r.score < perfectScore / 4).length / runs.length,
  };
}

/** A sweep of seeds, for a fixed mode and table size. */
export function sweep(opts: Omit<RunOpts, 'seed'> & { seeds: number[] }): RunResult[] {
  return opts.seeds.map((seed) => runNight({ ...opts, seed }));
}

export const seedsFrom = (base: number, n: number): number[] =>
  Array.from({ length: n }, (_, i) => base + i * 7919);
