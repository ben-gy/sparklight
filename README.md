# Sparklight

**A co-operative card game where you can see every hand but your own.**

🎮 Play: https://sparklight.benrichardson.dev

## What it is

Five plumes of light have to be raised from 1 to 5, and the crew is holding all the cards — face
out. Everyone at the table can read your hand and you cannot. On your turn you raise a card onto its
plume, throw one away, or spend one of eight **sparks** to point at a crewmate and name a single
colour or a single number.

Eight sparks is nowhere near enough for fifty cards, so a hint has to carry more than it says. The
whole crew plays one convention, and it fits on a card: *a hint has a focus — the newly-lit card on
your chop if it reached it, otherwise your newest newly-lit card. A number hint that reaches your
chop means **keep it**. Everything else means **raise it**.* Learning to say two things with one word
is the entire game, and the moment it clicks — when somebody points at a colour and you understand
they meant "not that one, the one next to it" — is what this is for.

Solo, you play against **Sorrel, Pell, Nim and Odile**, who follow that convention properly rather
than shuffling cards about. They count every card they can see, they never give a hint that would
mislead you, and across a few hundred simulated nights they finish around 19 or 20 out of 25. There
are three of them to choose between, and Steady really is gentler rather than just noisier. A dead
lobby is never a dead page here: the solo game is the game.

## How to play

**Raise** a card onto its plume — right number and the light climbs, wrong number and the sky
**hazes**. Three hazes ends the night. **Douse** a card to bin it and take a spark back. **Point** at
a crewmate and name one colour or one number, lighting every card of it in their hand.

Tap the thing you mean, then tap the verb in the bar at the bottom — two taps for everything, and the
second tap is always in the same place. Swipe a card down to douse it quickly. On desktop everything
is keyboard-reachable.

Beside each plume is a ladder of five marks: **▪** already raised, **○** spare copies left, **◉** the
last copy — do not douse it, **╱** all gone, so that plume can never get past the mark below. There
is no discard pile to search through; the ladder *is* the discard pile.

### Three nights

- **Vigil** — five colours, and a hint means exactly what it says.
- **Prism** — a sixth suit that *every* colour hint touches. Point at Cyan and you may be pointing at
  a Prism; a card pointed at twice, in two different colours, can only be one thing.
- **Onyx** — a sixth suit holding one single copy of each rank. Nothing in it can be replaced, so a
  hint stops being about what to raise and starts being about what not to lose.

## Multiplayer

Live peer-to-peer for 2–5, with **no game server**. Create a room and send the link, let a friend
scan the QR, or read them the four-letter code. Browsers talk to each other directly over WebRTC; a
public signalling relay only introduces them, and no game state is stored anywhere.

If the person holding the deck drops out, somebody else picks it up: they ask the room what they are
holding — everyone else can see it — and reshuffle the remainder, which costs nothing because nobody
had ever seen a card in the pile. The night carries on and can still finish. A crewmate who goes
quiet is covered by the crew's own bot rather than freezing the table.

**One honest caveat.** Somebody has to hold the deck, and whoever does could work out their own hand
with developer tools, because what is left is the deck minus everything they can already see. There
is no way around that without a server, and this game does not have one. So the game says who it is,
on screen, rather than hiding it.

## Tech

- Vite 6 + vanilla TypeScript
- DOM/CSS rendering
- Shared engine ([`@ben-gy/game-engine`](https://github.com/ben-gy/gh-game-engine)): P2P netcode,
  multi-round sessions, lobby + join QR, deterministic RNG, procedural audio, pointer gestures,
  mobile hardening
- Vitest: 198 tests, including a difficulty simulation over several hundred AI nights, a
  zero-tolerance mechanism audit that re-derives every hint from the true deal, a redaction invariant
  proving a masked replay is byte-identical to a full one, and a four-layer information gate proving
  the bot cannot see its own cards
- GitHub Pages hosting

No cookies, no fingerprinting, no third-party fonts, no asset files at all — every graphic is drawn
from code and every sound is synthesised at runtime. Anonymous, cookie-less page-view counts via
Cloudflare Web Analytics.

## Local dev

```bash
npm install
npm run dev
npm test
npm run build
npm run preview
```

## License

[GNU Affero General Public License v3.0 or later](./LICENSE), with an attribution
requirement added under section 7(b) — see [ADDITIONAL-TERMS.md](./ADDITIONAL-TERMS.md).

A separate commercial licence without the AGPL's source-disclosure obligations is
available on request: <hi@ben.gy>.

Third-party components keep their own licences — see [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md).
