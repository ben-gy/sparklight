# Game Plan: Sparklight

## Overview
- **Name:** Sparklight
- **Repo name:** sparklight
- **Tagline:** A co-operative card game where you can see every hand but your own.
- **Genre (directory category):** card

## Core Loop
Five (or six) plumes of light have to be raised from 1 to 5. Every card you hold is face-out — your
crew can see all of it and you can see none of it. On your turn you do exactly one thing: **raise** a
card onto its plume (right number, the light climbs; wrong number, the sky hazes, and three hazes
ends the night), **douse** a card to bin it and take a **spark** back, or spend a spark to **point**
at a crewmate and name one colour or one number, lighting up every card of it in their hand.

The tension is that eight sparks is nowhere near enough information for fifty cards, so a hint has to
mean more than it says. The whole crew plays one convention: *a hint has a focus — the newly-lit card
on your chop if it reached it, otherwise your newest newly-lit card; a rank hint that reaches your
chop means **keep it**, everything else means **raise it***. Learning to say two things with one word
is the game.

Win: every plume at 5. Lose: the third haze, or the pile running out with the sky unfinished. The
score is kept either way — the summary says the night ended early rather than zeroing everyone's
contribution.

## Controls
- **Primary input:** touch. Considered and rejected: gyroscope/accelerometer/microphone (principle
  #23). This is a game of quiet deduction played around a table, often on one phone passed between
  people — a sensor would be noise bolted onto it, and the last three builds in the registry
  (`brood`, `kiln`, `bracken`) are also tap games, so the queue rather than the input drove this
  one. The board-game initiative at the top of IDEAS.md is explicit that these are its priority.
- **Desktop:** everything is a real `<button>`, so tab + enter works throughout.
- **Mobile:** **tap the thing, then tap the verb.** The action bar is the only mutable-interactive
  region on the screen and it never moves, which is what lets twenty teammate cards, four of your
  own, six plumes and thirty census marks coexist at 375px. One gesture exists: **swipe down on your
  own card to douse it** — bound to dousing and nothing else, under the rule that *a gesture may only
  be bound to an action that cannot lose the game on a single mis-input*.

## Multiplayer
- **Mode:** live P2P, 2–5 players, plus a full solo game against bots.
- **Shape:** **co-op.** Not a choice so much as the mechanic: the entire content of the game is
  converting private knowledge into public knowledge through an expensive channel, and there is
  nothing to convert it *against*. Versus would require hiding information from a teammate you are
  already unable to see your own hand in front of.
- **What stops one strong player soloing it:** you cannot play your own cards knowingly. However good
  you are, every card you raise was raised because somebody else told you to. Skill shows up in what
  you *say*, and saying it well requires the receiver to read it well.
- **Topology:** host-authoritative deal, whole-log replay. The dealer shuffles from a seed it mints
  locally and never sends, and unicasts each peer the sight table with that peer's own cards masked
  out. Actions travel as one packed int; a guest **proposes** and the dealer commits, because raising
  a card you cannot see is a branch on a hidden value. Channels: `spk` (public), `spkeye` (private).
- **The one desync trap, and how it is closed:** a hint touches a subset of the target's slots, and
  the target is the one peer who cannot compute which. So the **touched-slot mask travels inside the
  action** and nobody derives it — while every *other* peer re-derives it from its own sight on
  replay and rejects a wrong one. `tests/sight.test.ts` proves the whole property by equality: a
  masked replay must produce byte-identical public state to a full one, at every ply, and it is
  mutation-verified to go red when the mask is re-derived instead.
- **Host leaves:** the promoted peer asks the room what it is holding (any peer can answer — they can
  all see it), and **reshuffles the remaining pile**, which is free because nobody has ever seen a
  pile card. It then keeps playing, badged on every screen as holding the deck.
- **Room entry:** create, type a code, or scan the QR — all three from the stock lobby.
- **Rematch:** `createRounds` inside the one room. Quorum plus a visible countdown; the summary
  offers Play again, Back to lobby and Menu.

## Juice Plan
Procedural audio only, and every cue is a glide so the table can be read with your eyes shut: raising
climbs (520→880Hz), dousing falls, a completed plume soars to 1560Hz, and hazing is the one ugly
noise in the game (a sawtooth 260→70Hz with a noise burst). Screen shake on a haze. A 3-2-1-GO
countdown with audio between the host's start and the first turn. Everything respects
`prefers-reduced-motion`.

## Style Direction
**Vibe:** cool-dark, close to cozy. Night sky, coloured light.
**Palette:** five light, saturated suit fills on a deep navy board, every one measured ≥3:1 against
both surfaces it can sit on. Colour is never the only channel — each suit also has a glyph and every
card carries its rank as a numeral.
**Theme:** dark.

## Technical Architecture
- **Stack:** vanilla TypeScript + Vite 6.
- **Render:** DOM/CSS — it is a card game; crisp text, easy hit targets, accessible by default.
- **Engine modules:** net, rematch, turn, lobby, rng, sound, storage, drag, mobile.
- **Persistence:** localStorage for mode, crew size, difficulty tier, mute and "seen how-to".

## The census, instead of a discard pile
Every digital game of this shape renders a growing row of small discarded cards that nobody reads. It
exists to answer one question — *how many copies of that are left?* — so this answers it directly: a
five-cell ladder beside every plume, marked ▪ raised / ○ spare / ◉ last copy / ╱ all gone. Thirty
marks, permanently on screen, and the ash heap is not drawn at all.

## Non-Goals
No public-room matchmaking (a game this quiet wants people you know). No spectator chat. No account,
no cloud save, no daily seed.

## How To Play (player-facing copy)
Everyone is building five plumes of light, one colour each, from 1 up to 5. You can see every hand at
the table except your own. On your turn: **raise** a card onto its plume, **douse** one to take a
spark back, or spend a spark to **point** at a crewmate and name one colour or number.

A hint has a focus — the newly-lit card on your chop if the hint reached it, otherwise your newest
newly-lit card. If the focus is on your chop and the hint named a **number**, it means **keep it**.
Otherwise it means **raise it**.
