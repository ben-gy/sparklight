// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Ben Richardson
//
// room-code.test.ts — live-P2P contract gate #1. Every plausible way of typing a code must
// canonicalise to the exact bytes the invite link carries.
//
// Get this wrong and there is no error to see: both peers are in a room with the right code on the
// screen, each hosting, each dealing a deck nobody else will ever be sent. In Sparklight that reads
// as a night where your crewmate simply never says anything, which is a state the game is otherwise
// designed to make impossible.

import { describe, expect, it } from 'vitest';
import { inviteLink, normalizeRoomCode } from '@ben-gy/game-engine/lobby';

const CANON = 'K7QM';

/** What the link actually carries, read back out of it rather than assumed. */
const codeInLink = (code: string): string => new URL(inviteLink(code)).searchParams.get('room') ?? '';

describe('a hand-typed code reaches the same room as the link', () => {
  const typings: Array<[string, string]> = [
    ['exactly as printed', 'K7QM'],
    ['lower case (the phone keyboard default)', 'k7qm'],
    ['mixed case', 'k7Qm'],
    ['leading and trailing whitespace', '  K7QM  '],
    ['read aloud with a dash', 'K7-QM'],
    ['spaced out for legibility', 'K 7 Q M'],
    ['lower case with dashes and spaces at once', ' k7-q m '],
    ['pasted with a stray newline', 'K7QM\n'],
    ['pasted with a tab', '\tk7qm'],
  ];

  for (const [why, raw] of typings) {
    it(`${why}: ${JSON.stringify(raw)} -> ${CANON}`, () => {
      expect(normalizeRoomCode(raw)).toBe(CANON);
      expect(codeInLink(normalizeRoomCode(raw)), 'the typed code and the invite link are different rooms').toBe(
        codeInLink(CANON),
      );
    });
  }

  it('all of them agree with each other, not just with the constant', () => {
    const results = new Set(typings.map(([, raw]) => normalizeRoomCode(raw)));
    expect(results.size, `${[...results].join(', ')} — these are different rooms`).toBe(1);
  });

  it('the bytes in the invite link are already canonical, so a scanned QR needs no cleaning', () => {
    const carried = codeInLink(CANON);
    expect(carried).toBe(CANON);
    expect(normalizeRoomCode(carried), 'the link carries something normalisation would change').toBe(carried);
  });
});

describe('the canonical form is a fixed point', () => {
  it('normalising twice is the same as normalising once', () => {
    for (const raw of ['k7qm', ' K7-QM ', 'abcd', 'ZZ99', '', 'a b c d e f g h i j']) {
      const once = normalizeRoomCode(raw);
      expect(normalizeRoomCode(once), `not idempotent for ${JSON.stringify(raw)}`).toBe(once);
    }
  });
});

describe('what it strips, and what it must not', () => {
  it('drops punctuation and separators entirely', () => {
    expect(normalizeRoomCode('K7.Q,M!')).toBe(CANON);
  });
  it('drops non-ASCII rather than passing bytes a room id cannot carry', () => {
    expect(normalizeRoomCode('K7QMé')).toBe(CANON);
    expect(normalizeRoomCode('K7QM✨')).toBe(CANON);
  });
  it('keeps digits — the alphabet is alphanumeric, not letters', () => {
    expect(normalizeRoomCode('2345')).toBe('2345');
  });
  it('returns empty for input with nothing usable in it, rather than throwing', () => {
    expect(normalizeRoomCode('---')).toBe('');
    expect(normalizeRoomCode('   ')).toBe('');
    expect(normalizeRoomCode('')).toBe('');
  });
});
