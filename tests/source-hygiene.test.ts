// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Ben Richardson
//
// source-hygiene.test.ts — properties of the SOURCE, not of the game.
//
// The literal-control-byte check is the one with history. A raw control byte compiles and runs
// perfectly, then `file` reports the source as "data", git treats it as binary, `diff` refuses it —
// and **plain grep silently matches nothing in it**, so any audit that greps the file gets an
// all-clear it did not earn. That has bitten this factory twice, and the second one survived review
// precisely because grep found nothing.
//
// The layout invariants at the bottom are the ratchets from principle #20: each pins a real bug this
// game shipped for one build, at source level, where jsdom can see it.

import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';

const root = resolve(__dirname, '..');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|css|html|json|md)$/.test(name)) out.push(p);
  }
  return out;
}

const srcFiles = walk(resolve(root, 'src'));
const testFiles = walk(resolve(root, 'tests'));
const read = (p: string): string => readFileSync(p, 'utf8');
const css = read(resolve(root, 'src/styles/main.css'));

describe('the source is text', () => {
  it('contains no literal control bytes anywhere', () => {
    const offenders: string[] = [];
    for (const f of [...srcFiles, ...testFiles]) {
      const s = read(f);
      // Tab, newline and carriage return are the only control characters a source file may hold.
      if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(s)) offenders.push(f.replace(root, ''));
    }
    expect(offenders).toEqual([]);
  });

  it('has an SPDX header on every first-party source file', () => {
    const missing = srcFiles
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts') && !f.endsWith('vite-env.ts'))
      .filter((f) => !read(f).includes('SPDX-License-Identifier: AGPL-3.0-or-later'))
      .map((f) => f.replace(root, ''));
    expect(missing).toEqual([]);
  });

  it('ships no console noise', () => {
    const noisy = srcFiles
      .filter((f) => f.endsWith('.ts'))
      .filter((f) => /\bconsole\.(log|error|warn|info|debug)\s*\(/.test(read(f)))
      .map((f) => f.replace(root, ''));
    expect(noisy).toEqual([]);
  });

  it('never copies engine source into the game', () => {
    const vendored = srcFiles.filter((f) => /src\/(engine|patterns)\//.test(f));
    expect(vendored).toEqual([]);
    // Engine modules are imported by their package path, never by a relative one.
    for (const f of srcFiles.filter((x) => x.endsWith('.ts'))) {
      expect(read(f)).not.toMatch(/from '\.\.?\/.*game-engine/);
    }
  });
});

describe('layout invariants that pin a bug this game actually shipped', () => {
  /**
   * The Quit button was `position: absolute; top: 6px; right: 8px` for one build, and at 375px it
   * sat squarely on top of the fifth plume — hiding that colour's height and half its census ladder,
   * in every mode, on every phone. jsdom has no layout engine so nothing could see it but a browser;
   * this asserts the STRUCTURE that makes the overlap impossible instead.
   */
  it('keeps Quit in the counters flow rather than floated over the board', () => {
    const table = read(resolve(root, 'src/table.ts'));
    expect(table).toMatch(/this\.counters\.append\([^)]*this\.quitBtn/);
    const quitRule = css.match(/\.quit\s*\{[^}]*\}/)?.[0] ?? '';
    expect(quitRule).not.toMatch(/position:\s*(absolute|fixed)/);
  });

  /**
   * A landscape phone is 812x375: wide enough to match the desktop query and only 375px tall. With
   * `min-height: 100dvh` the column grew past the window and took the whole dock — your hand and
   * every verb in the game — off the bottom of the screen with no way to scroll to it.
   */
  it('pins the table to the viewport height so the dock can never slide off the bottom', () => {
    const rule = css.match(/\.table-screen\s*\{[^}]*\}/)?.[0] ?? '';
    expect(rule).toMatch(/height:\s*100dvh/);
    expect(rule).toMatch(/max-height:\s*100dvh/);
    expect(rule).not.toMatch(/min-height:\s*100dvh/);
    // And the one child that is allowed to absorb the overflow really does.
    const seats = css.match(/\.seats\s*\{[^}]*\}/)?.[0] ?? '';
    expect(seats).toMatch(/overflow-y:\s*auto/);
    expect(seats).toMatch(/min-height:\s*0/);
  });

  /**
   * The short-viewport block must come AFTER the width query. Same specificity, so source order is
   * the only thing deciding it — move it up and the landscape bug returns silently.
   */
  it('puts the short-viewport rules last, which is the only reason they win', () => {
    const wide = css.indexOf('@media (min-width: 760px)');
    const short = css.indexOf('@media (max-height: 560px)');
    expect(wide).toBeGreaterThan(-1);
    expect(short).toBeGreaterThan(-1);
    expect(short).toBeGreaterThan(wide);
  });

  it('ships the [hidden] guard Safari needs', () => {
    expect(css).toMatch(/\[hidden\]\s*\{\s*display:\s*none\s*!important/);
  });

  /**
   * A percentage in a custom property used for both a width and a height resolves against an
   * auto-sized row and collapses to a strip. Nothing here should be sizing a board from one.
   */
  it('sizes the plume rack from a track count, never a percentage', () => {
    const plumes = css.match(/\.plumes\s*\{[^}]*\}/)?.[0] ?? '';
    expect(plumes).toMatch(/minmax\(0,\s*1fr\)/);
    expect(plumes).not.toMatch(/%/);
  });

  it('hides the site footer during a live round', () => {
    expect(read(resolve(root, 'src/main.ts'))).toMatch(/classList\.toggle\('playing'/);
  });
});
