// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Ben Richardson
//
// manifest.test.ts — the promises the whole catalogue makes, asserted against the shipped HTML.
//
// Self-contained, no CDN assets, no third-party fonts, exactly two sanctioned external scripts, the
// installable-to-a-home-screen set, and the SEO files. None of it is visible to a player, and all of
// it is the kind of thing that rots silently.

import { describe, expect, it } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(__dirname, '..');
const html = readFileSync(resolve(root, 'index.html'), 'utf8');
const read = (p: string): string => readFileSync(resolve(root, p), 'utf8');

describe('source hygiene of the shipped page', () => {
  it('loads exactly the two sanctioned external scripts and nothing else', () => {
    const scripts = [...html.matchAll(/<script[^>]*src="([^"]+)"/g)].map((m) => m[1]);
    const external = scripts.filter((s) => /^https?:/.test(s));
    expect(external.sort()).toEqual([
      'https://feedback.benrichardson.dev/w.js',
      'https://static.cloudflareinsights.com/beacon.min.js',
    ]);
  });

  it('pulls no third-party fonts or stylesheets', () => {
    const links = [...html.matchAll(/<link[^>]*href="([^"]+)"/g)].map((m) => m[1]);
    for (const href of links) expect(href).not.toMatch(/^https?:/);
    expect(html).not.toMatch(/fonts\.googleapis|fonts\.gstatic|typekit|@import\s+url\(/i);
  });

  it('keeps the Cloudflare beacon, which is the only analytics in the catalogue', () => {
    expect(html).toContain('static.cloudflareinsights.com/beacon.min.js');
    expect(html).toContain('data-cf-beacon');
  });

  it('mounts the hosted feedback widget rather than vendoring one', () => {
    expect(html).toContain('https://feedback.benrichardson.dev/w.js');
    expect(existsSync(resolve(root, 'src/feedback.ts'))).toBe(false);
  });

  it('has no canonical link, which the Pages redirect already handles', () => {
    expect(html).not.toMatch(/rel="canonical"/);
  });
});

describe('installable to a home screen', () => {
  it('ships a manifest with the three icon sizes Android needs', () => {
    const m = JSON.parse(read('public/manifest.webmanifest')) as {
      display: string;
      theme_color: string;
      background_color: string;
      icons: Array<{ sizes: string; purpose?: string }>;
    };
    expect(m.display).toBe('standalone');
    expect(m.theme_color).toMatch(/^#/);
    expect(m.background_color).toMatch(/^#/);
    const sizes = m.icons.map((i) => i.sizes);
    expect(sizes).toContain('192x192');
    expect(sizes).toContain('512x512');
    // Android crops a non-maskable icon into a circle and eats the corners.
    expect(m.icons.some((i) => (i.purpose ?? '').includes('maskable'))).toBe(true);
  });

  it('ships the iOS set in the head, because iOS ignores the manifest icons entirely', () => {
    expect(html).toMatch(/rel="apple-touch-icon"/);
    expect(html).toMatch(/name="apple-mobile-web-app-capable"/);
    expect(html).toMatch(/name="apple-mobile-web-app-status-bar-style"/);
    expect(html).toMatch(/name="apple-mobile-web-app-title"/);
    expect(html).toMatch(/<link rel="manifest"/);
  });

  it('has the icon files the manifest and the head point at', () => {
    for (const f of [
      'public/icons/icon-192.png',
      'public/icons/icon-512.png',
      'public/icons/icon-512-maskable.png',
      'public/icons/apple-touch-icon.png',
      'public/favicon.svg',
    ]) {
      expect(existsSync(resolve(root, f)), `${f} is missing`).toBe(true);
    }
  });

  it('ships no service worker, so a deploy is never served stale', () => {
    expect(existsSync(resolve(root, 'public/sw.js'))).toBe(false);
    expect(html).not.toMatch(/serviceWorker/);
  });
});

describe('the invisible files', () => {
  it('pins the custom domain', () => {
    expect(read('public/CNAME').trim()).toBe('sparklight.benrichardson.dev');
  });

  it('ships robots, a sitemap, the IndexNow key and a social card', () => {
    expect(read('public/robots.txt')).toContain('sparklight.benrichardson.dev/sitemap.xml');
    expect(read('public/sitemap.xml')).toContain('https://sparklight.benrichardson.dev/');
    const key = '133936b7b2ab337d2e2288fd7dd7c30f';
    expect(read(`public/${key}.txt`).trim()).toBe(key);
    expect(existsSync(resolve(root, 'public/og.png'))).toBe(true);
  });

  it('carries the structured data and the social meta the card needs', () => {
    expect(html).toContain('"@type": "VideoGame"');
    expect(html).toMatch(/property="og:image" content="https:\/\/sparklight\.benrichardson\.dev\/og\.png"/);
    expect(html).toMatch(/name="twitter:card" content="summary_large_image"/);
  });

  it('keeps the viewport hardened, which iOS needs on top of the meta tag', () => {
    expect(html).toMatch(/viewport-fit=cover/);
    expect(read('src/main.ts')).toContain('hardenViewport()');
  });
});

describe('licensing', () => {
  it('is AGPL, with the attribution rider and the notices', () => {
    const pkg = JSON.parse(read('package.json')) as { license: string; dependencies: Record<string, string> };
    expect(pkg.license).toBe('AGPL-3.0-or-later');
    for (const f of ['LICENSE', 'ADDITIONAL-TERMS.md', 'CONTRIBUTING.md', 'THIRD-PARTY-NOTICES.md', 'public/third-party-notices.txt']) {
      expect(existsSync(resolve(root, f)), `${f} is missing`).toBe(true);
    }
    expect(read('LICENSE')).toContain('GNU AFFERO GENERAL PUBLIC LICENSE');
  });

  it('depends on the engine by tag and never on trystero directly', () => {
    const pkg = JSON.parse(read('package.json')) as { dependencies: Record<string, string> };
    expect(pkg.dependencies['@ben-gy/game-engine']).toBe('github:ben-gy/gh-game-engine#v1.3.2');
    // Trystero arrives through the engine, pinned exactly. A direct dep re-opens the door to the
    // game and the engine resolving two different builds of it.
    expect(pkg.dependencies['trystero']).toBeUndefined();
  });
});
