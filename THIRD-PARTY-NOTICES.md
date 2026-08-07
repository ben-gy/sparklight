# Third-party notices

**Sparklight** is licensed under the [GNU Affero General Public License v3.0 or
later](./LICENSE), with an attribution requirement added under section 7(b) — see
[ADDITIONAL-TERMS.md](./ADDITIONAL-TERMS.md). The components below keep their own licences.

This list is derived from what is **actually in the shipped bundle** (the `sources` of
`dist/**/*.js.map`), not from the dependency tree. That distinction matters: the engine declares an
optional firebase/libp2p signalling stack, so `npm ls --omit=dev --all` reports a couple of hundred
packages for a game whose bundle contains **three**. Attributing the other two hundred would be
noise that hides the three that are genuinely there.

| Component | Version | Licence | Why it is here |
|---|---|---|---|
| [`@ben-gy/game-engine`](https://github.com/ben-gy/gh-game-engine) | 1.3.2 | MIT | The shared peer-to-peer engine: netcode, rounds/rematch, lobby, join QR, deterministic RNG, storage, procedural audio, pointer-gesture classifier, mobile hardening. |
| [`trystero`](https://github.com/dmotz/trystero) | 0.21.8 | MIT | WebRTC peer-to-peer rooms over public signalling relays. Arrives through the engine, pinned exactly — never a direct dependency of a game. |
| [`@noble/secp256k1`](https://github.com/paulmillr/noble-secp256k1) | 3.1.0 | MIT | Elliptic-curve signatures, used by Trystero's nostr signalling strategy. |

## Build-time only

`vite`, `typescript`, `vitest`, `jsdom` and `@types/node` are development dependencies. They shape
the build, but no part of them is served to a player.

## Assets

There are none. Every graphic in Sparklight — the cards, the suit glyphs, the plume rack, the census
ladder, the icons, the social card and the favicon — is drawn from code, and every sound is
synthesised procedurally at runtime through the Web Audio API. No fonts, images or audio files are
downloaded, from this origin or any other, which is also why the game works offline.

## Game rules

The mechanic Sparklight is built on — a co-operative game in which each player sees every hand but
their own, and spends a limited pool of tokens to hint at colours and numbers — is a game *mechanic*,
and mechanics are not copyrightable. Every name, every colour, every glyph, all of the rendering and
all of the copy here are original to this implementation. No title, artwork, component design or
rules text has been copied from any published game.
