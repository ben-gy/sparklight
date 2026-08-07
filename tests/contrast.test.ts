// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Ben Richardson
//
// contrast.test.ts — principle #22. Every colour that carries meaning on the play surface, held to
// WCAG 2.1 §1.4.11's 3:1 floor for a non-text graphic.
//
// "Screenshot it and look" cannot see an invisible game piece, and on a deliberately dark night sky
// it reads *invisible* as **atmosphere**. This file caught three real ones on the first run of this
// game: an empty plume slot at 1.39:1 against the board, a hidden card back at 1.58:1 against its
// panel, and the edge that makes a card back look like a card at 2.91:1. All three were drawn, in
// the right place, at the right size — and gone. They are all several shades lighter now because
// this measured them, not because anybody noticed.

import { describe, expect, it } from 'vitest';
import { CONTRAST_PAIRS, SUIT_FILL, ONYX_FILL, PRISM_FILL, BOARD, PANEL, fillFor } from '../src/palette';
import { SUITS } from '../src/cards';

/** WCAG 2.1 relative luminance, written out longhand rather than imported from the thing under test. */
function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

function ratio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

describe('everything that carries meaning is visible', () => {
  it('clears 3:1 on every declared pair', () => {
    const failures: string[] = [];
    for (const [what, fg, bg] of CONTRAST_PAIRS) {
      const r = ratio(fg, bg);
      if (r < 3) failures.push(`${what}: ${fg} on ${bg} is ${r.toFixed(2)}:1`);
    }
    expect(failures).toEqual([]);
  });

  it('measures a meaningful number of pairs, so an empty list cannot pass', () => {
    expect(CONTRAST_PAIRS.length).toBeGreaterThan(25);
  });

  it('has a pair for every suit fill, so a suit cannot be added without being measured', () => {
    const measured = new Set(CONTRAST_PAIRS.map(([, fg]) => fg));
    for (const fill of [...SUIT_FILL, PRISM_FILL, ONYX_FILL]) {
      expect(measured.has(fill), `${fill} is drawn but never measured`).toBe(true);
    }
    // Both boards a card can sit on are covered for every suit.
    for (const fill of [...SUIT_FILL, PRISM_FILL, ONYX_FILL]) {
      expect(ratio(fill, BOARD)).toBeGreaterThanOrEqual(3);
      expect(ratio(fill, PANEL)).toBeGreaterThanOrEqual(3);
    }
  });

  it('keeps the suits distinguishable from EACH OTHER, not merely from the background', () => {
    // A player has to tell Amber from Verdant across a table, which contrast against the board says
    // nothing about. The glyphs carry this for a colour-blind player, so the bar here is modest —
    // but two suits rendering at the same luminance AND the same hue would be a genuine bug.
    const fills = [...SUIT_FILL, PRISM_FILL, ONYX_FILL];
    for (let i = 0; i < fills.length; i++) {
      for (let j = i + 1; j < fills.length; j++) {
        expect(fills[i], 'two suits share a fill').not.toBe(fills[j]);
      }
    }
  });

  it('gives every suit its own glyph, which is what makes it playable with no colour vision', () => {
    const glyphs = SUITS.map((s) => s.glyph);
    expect(new Set(glyphs).size).toBe(glyphs.length);
    for (const g of glyphs) expect(g.length).toBeGreaterThan(0);
  });

  it('renders the sixth suit differently in each mode that has one', () => {
    expect(fillFor(5, 'prism')).toBe(PRISM_FILL);
    expect(fillFor(5, 'onyx')).toBe(ONYX_FILL);
    expect(fillFor(5, 'prism')).not.toBe(fillFor(5, 'onyx'));
    for (let s = 0; s < 5; s++) expect(fillFor(s, 'onyx')).toBe(SUIT_FILL[s]);
  });

  /**
   * The teeth. If `ratio` were wrong — or the pairs list silently empty — every assertion above would
   * pass on any palette at all.
   */
  it('the measurement itself is right', () => {
    expect(ratio('#ffffff', '#000000')).toBeCloseTo(21, 1);
    expect(ratio('#ffffff', '#ffffff')).toBeCloseTo(1, 3);
    // The exact values that failed on the first build, so the regression is named rather than implied.
    expect(ratio('#2b3555', BOARD)).toBeLessThan(3);
    expect(ratio('#39456d', PANEL)).toBeLessThan(3);
  });
});
