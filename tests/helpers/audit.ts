// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Ben Richardson
//
// audit.ts — THE MECHANISM AUDIT (principle #21).
//
// It re-derives what SHOULD have happened from the event stream and the true deal, using the printed
// rules of the game written out longhand HERE, and counts every disagreement with what the game
// actually did.
//
// It deliberately imports NOTHING from src/ except the shape of an event. Not cards.ts, not game.ts,
// not the copy counts. An audit that calls `hintMask()` to check `hintMask()` is a tautology: it
// stays green when the rule it is checking is wrong, which is the exact failure this file exists to
// prevent.
//
// WHY THIS GAME NEEDS ONE MORE THAN MOST. Sparklight's difficulty sim measures the crew's SCORE, and
// a score is a number that goes down for a hundred honest reasons. If hints quietly touched the
// wrong cards — one slot out, say — every crew would simply do worse, the curve would still look
// like a curve, and it would ship. `untruthfulHints` is the counter that cannot be explained away:
// a hint either named exactly the cards it touched or it lied, and there is no acceptable rate of
// lying. Shipped code scores 0; a one-slot bug scores in the thousands.
//
// Every counter below is a COUNT OF RULE VIOLATIONS held at zero, never a duration or an average —
// a threshold you have to tune is a threshold that ships the bug.
//
// The rules, restated:
//   * a card is `suit * 8 + rank`; rank runs 1..5
//   * an ordinary suit holds 3/2/2/2/1 copies of ranks 1..5; a singleton sixth suit holds one each
//   * a colour hint touches every card of that colour, PLUS every card of a wild sixth suit
//   * a rank hint touches every card of that rank
//   * a hint must touch at least one card, may not be aimed at yourself, and costs one spark
//   * a raise succeeds iff its plume stands at exactly rank - 1; a success to rank 5 returns a spark
//   * a failed raise burns one haze and ashes the card; a douse ashes it and returns one spark
//   * sparks never exceed 8 and never fall below 0; dousing at 8 is illegal
//   * the night ends on the third haze, on every plume full, or one lap after the pile runs dry

import type { Ev } from '../../src/game';

const AUDIT_MAX_SPARKS = 8;
const AUDIT_MAX_HAZE = 3;
const AUDIT_TOP = 5;
const AUDIT_COPIES = [0, 3, 2, 2, 2, 1];
const aSuit = (c: number): number => c >> 3;
const aRank = (c: number): number => c & 7;

export type Sixth = 'prism' | 'onyx' | null;

/** Restated from the rules: a wild sixth suit answers to every colour hint. */
function auditTouched(c: number, kind: number, value: number, sixth: Sixth): boolean {
  if (kind === 1) return aRank(c) === value;
  if (aSuit(c) === value) return true;
  return sixth === 'prism' && aSuit(c) === 5;
}

export interface AuditReport {
  /** A hint named a set of slots that is not the set its own criterion actually matches. */
  untruthfulHints: number;
  /** A hint that touched nothing, or that a seat aimed at itself. */
  voidHints: number;
  /** A card was raised or doused out of a slot that did not hold it. */
  phantomCards: number;
  /** The same physical card left the deck twice. */
  duplicateCards: number;
  /** The game called a raise a success when the plume did not want it, or the reverse. */
  misjudgedRaises: number;
  /** The spark pool moved by something other than what the action was worth, or left 0..8. */
  sparkFaults: number;
  /** Haze at the end disagrees with the number of failed raises. */
  hazeFaults: number;
  /** A seat acted when it was not its turn. */
  outOfTurn: number;
  /** The night carried on past a condition that ends it, or stopped short of one that does not. */
  badEndings: number;
  /** The reported final score is not the sum of the plumes the events built. */
  wrongScore: number;
  /** Actions audited, so an all-zero report cannot be mistaken for an audit that never ran. */
  actionsSeen: number;
  hintsSeen: number;
  notes: string[];
}

export function emptyReport(): AuditReport {
  return {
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
    actionsSeen: 0,
    hintsSeen: 0,
    notes: [],
  };
}

export function merge(a: AuditReport, b: AuditReport): AuditReport {
  const out = emptyReport();
  for (const k of Object.keys(out) as Array<keyof AuditReport>) {
    if (k === 'notes') continue;
    (out[k] as number) = (a[k] as number) + (b[k] as number);
  }
  out.notes = [...a.notes, ...b.notes].slice(0, 12);
  return out;
}

export interface AuditInput {
  events: Ev[];
  /** Deck position -> the card that really sat there. The TRUE table, never a peer's masked copy. */
  truth: number[];
  players: number;
  first: number;
  sixth: Sixth;
  deckSize: number;
  label?: string;
}

/**
 * Audit one night from its events alone. Every piece of state below — hands, plumes, sparks, haze,
 * whose turn it is — is rebuilt here from scratch, so the game's own copies are never consulted.
 */
export function auditGame(input: AuditInput): AuditReport {
  const { events, truth, players, first, sixth, deckSize, label = '' } = input;
  const r = emptyReport();
  const note = (s: string): void => {
    if (r.notes.length < 12) r.notes.push(label ? `${label}: ${s}` : s);
  };

  const hands: number[][] = Array.from({ length: players }, () => []);
  const plumes: number[] = Array.from({ length: 6 }, () => 0);
  const dealt = new Set<number>();
  const seenCards: number[] = [];
  let sparks = AUDIT_MAX_SPARKS;
  let haze = 0;
  let turn = first;
  let turnNo = 0;
  let drawn = 0;
  let endsAfter = -1;
  // The deck itself, checked against the printed composition rather than taken on trust. A game that
  // built the wrong deck would otherwise sail through every other counter here.
  const composition = new Map<number, number>();
  for (const c of truth) composition.set(c, (composition.get(c) ?? 0) + 1);
  for (const [c, n] of composition) {
    const suit = aSuit(c);
    const allowed = sixth === 'onyx' && suit === 5 ? 1 : AUDIT_COPIES[aRank(c)];
    if (n !== allowed || suit > (sixth ? 5 : 4)) {
      r.duplicateCards++;
      note(`the deck holds ${n} copies of suit ${suit} rank ${aRank(c)}; the rules allow ${allowed}`);
    }
  }

  let dealing = true;
  const dealTarget = players * (players <= 3 ? 5 : 4);
  let over = false;
  let failedRaises = 0;

  const advance = (): void => {
    // Restated end conditions, checked in the same order the printed rules give them.
    if (haze >= AUDIT_MAX_HAZE || plumesFull() || (endsAfter >= 0 && turnNo >= endsAfter)) {
      over = true;
      return;
    }
    turnNo++;
    turn = (turn + 1) % players;
  };
  const suitCount = sixth ? 6 : 5;
  const plumesFull = (): boolean => {
    for (let s = 0; s < suitCount; s++) if (plumes[s] < AUDIT_TOP) return false;
    return true;
  };

  const act = (seat: number, what: string): void => {
    r.actionsSeen++;
    if (over) {
      r.badEndings++;
      note(`seat ${seat} took a ${what} after the night had already ended`);
    }
    if (seat !== turn) {
      r.outOfTurn++;
      note(`seat ${seat} ${what}d on seat ${turn}'s turn (turn ${turnNo})`);
    }
  };

  for (const e of events) {
    if (e.k === 'draw') {
      const real = truth[e.pos];
      if (real === undefined) {
        r.phantomCards++;
        note(`seat ${e.seat} drew position ${e.pos}, which the deck never held`);
      }
      if (dealt.has(e.pos)) {
        r.duplicateCards++;
        note(`deck position ${e.pos} was dealt twice`);
      }
      dealt.add(e.pos);
      seenCards.push(real);
      hands[e.seat].push(e.pos);
      drawn++;
      if (dealing && drawn >= dealTarget) dealing = false;
      if (drawn >= deckSize && endsAfter < 0) endsAfter = turnNo + players - 1;
      continue;
    }

    if (e.k === 'point') {
      r.hintsSeen++;
      act(e.seat, 'point');
      if (e.target === e.seat) {
        r.voidHints++;
        note(`seat ${e.seat} pointed at itself`);
      }
      if (e.slots.length === 0) {
        r.voidHints++;
        note(`seat ${e.seat} spent a spark on a hint that touched nothing`);
      }
      // THE CENTREPIECE. Re-derive the touched set from the true cards in the target's hand and
      // compare it, exactly, to what the game told the target. No tolerance: a hint is a promise.
      const hand = hands[e.target] ?? [];
      const expected: number[] = [];
      for (let i = 0; i < hand.length; i++) {
        if (auditTouched(truth[hand[i]], e.kind, e.value, sixth)) expected.push(i);
      }
      const got = [...e.slots].sort((a, b) => a - b);
      if (expected.join(',') !== got.join(',')) {
        r.untruthfulHints++;
        note(
          `hint ${e.kind === 1 ? 'rank' : 'colour'} ${e.value} to seat ${e.target} named slots [${got}], ` +
            `but the cards there are [${hand.map((p) => truth[p])}] which match [${expected}]`,
        );
      }
      if (sparks <= 0) {
        r.sparkFaults++;
        note(`seat ${e.seat} pointed with no sparks left`);
      }
      sparks--;
      advance();
      continue;
    }

    if (e.k === 'raise' || e.k === 'douse') {
      act(e.seat, e.k);
      const hand = hands[e.seat];
      const pos = hand[e.slot];
      const real = pos === undefined ? undefined : truth[pos];
      if (real === undefined || real !== e.card) {
        r.phantomCards++;
        note(`seat ${e.seat} ${e.k}d ${e.card} from slot ${e.slot}, which held ${real ?? 'nothing'}`);
      }
      hand.splice(e.slot, 1);

      if (e.k === 'raise') {
        const c = real ?? e.card;
        const wants = plumes[aSuit(c)] === aRank(c) - 1 && aSuit(c) < suitCount;
        if (wants !== e.ok) {
          r.misjudgedRaises++;
          note(
            `raise of ${c} (suit ${aSuit(c)} rank ${aRank(c)}) onto a plume at ${plumes[aSuit(c)]} ` +
              `was called ${e.ok ? 'good' : 'a failure'}; the rules say ${wants ? 'good' : 'a failure'}`,
          );
        }
        if (wants) {
          plumes[aSuit(c)] = aRank(c);
          if (aRank(c) === AUDIT_TOP && sparks < AUDIT_MAX_SPARKS) sparks++;
        } else {
          haze++;
          failedRaises++;
        }
      } else {
        if (sparks >= AUDIT_MAX_SPARKS) {
          r.sparkFaults++;
          note(`seat ${e.seat} doused at a full spark pool, which the rules forbid`);
        }
        if (sparks < AUDIT_MAX_SPARKS) sparks++;
      }
      if (sparks < 0 || sparks > AUDIT_MAX_SPARKS) {
        r.sparkFaults++;
        note(`spark pool left its range at ${sparks}`);
      }
      advance();
      continue;
    }

    if (e.k === 'end') {
      const built = plumes.slice(0, suitCount).reduce((a, b) => a + b, 0);
      if (built !== e.score) {
        r.wrongScore++;
        note(`the night reported ${e.score}; the plumes the events built total ${built}`);
      }
      /**
       * Compared against what the GAME reported, not against another of our own variables.
       *
       * The first version of this line read `min(failedRaises) !== min(haze)` — and `haze++` and
       * `failedRaises++` happen on the same branch six lines apart, so it was `x !== x`, a counter
       * that could never fire no matter how broken the game was. An adversarial review of the audit
       * caught it. That is the whole hazard of a mechanism audit: it looks exactly as green when it
       * is checking nothing as when it is checking everything.
       */
      if (haze !== e.haze) {
        r.hazeFaults++;
        note(`the night reported haze ${e.haze}; the failed raises in the stream total ${haze}`);
      }
      if (sparks !== e.sparks) {
        r.sparkFaults++;
        note(`the night reported ${e.sparks} sparks; the actions in the stream account for ${sparks}`);
      }
      if (failedRaises !== haze) {
        r.hazeFaults++;
        note('a haze was burned by something other than a failed raise');
      }
      const reasonHolds =
        (e.reason === 'haze' && haze >= AUDIT_MAX_HAZE) ||
        (e.reason === 'perfect' && plumesFull()) ||
        (e.reason === 'deck' && endsAfter >= 0 && turnNo >= endsAfter) ||
        // Not a rules ending: the room emptied out. It can happen at any point, so there is nothing
        // about the position to verify — only that the score reported still matches the plumes,
        // which is checked above and applies to every ending alike.
        e.reason === 'alone';
      if (!reasonHolds) {
        r.badEndings++;
        note(`the night ended as '${e.reason}' with haze ${haze}, turn ${turnNo}, endsAfter ${endsAfter}`);
      }
      over = true;
    }
  }

  if (!over) {
    r.badEndings++;
    note('the night never ended');
  }
  void dealTarget;
  void seenCards;
  return r;
}

/** Every zero-tolerance counter, so a test can assert the whole set in one line. */
export function violations(r: AuditReport): Record<string, number> {
  return {
    untruthfulHints: r.untruthfulHints,
    voidHints: r.voidHints,
    phantomCards: r.phantomCards,
    duplicateCards: r.duplicateCards,
    misjudgedRaises: r.misjudgedRaises,
    sparkFaults: r.sparkFaults,
    hazeFaults: r.hazeFaults,
    outOfTurn: r.outOfTurn,
    badEndings: r.badEndings,
    wrongScore: r.wrongScore,
  };
}
