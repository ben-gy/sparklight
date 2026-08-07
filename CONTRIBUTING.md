# Contributing to Kiln

Thanks for your interest in improving Kiln.

## Copyright assignment (required)

By submitting a contribution (a pull request, patch, or any other change) you
**assign the copyright in that contribution to Ben Richardson**, and you confirm
you have the right to do so. This keeps the copyright in the project held by a
single party, so the project can continue to be offered under both the
[GNU AGPL-3.0-or-later](./LICENSE) and a separate commercial licence (see
[ADDITIONAL-TERMS.md](./ADDITIONAL-TERMS.md)).

If you cannot assign copyright, please open an issue to discuss before sending a
pull request.

## Ground rules

- Keep the game **self-contained**: no CDN assets, no third-party fonts, no
  trackers beyond the existing Cloudflare Web Analytics beacon and the hosted
  feedback widget. Art and audio stay procedural.
- The shared engine (`@ben-gy/game-engine`) is a **dependency** — never vendor or
  edit it from here.
- Run `npm test` and `npm run build` before opening a pull request; both must pass.
- New gameplay needs tests. The load-bearing invariant in this repository is the
  **rules engine**: the take-and-tumble, the load restrictions, the round-end lay
  and its ordering, the Spoil ladder, the Trowel and the end trigger are all
  re-derived independently in `tests/audit/rulebook.ts` from constants that are
  deliberately *not* imported from `src/`. If you change a rule, change the
  independent derivation too — and make sure its positive controls still fire. An
  audit that imports the game's own tables proves nothing; it goes green against a
  mutated formula.
- **`Table` must never learn what is in the bag.** The whole reason the bot can
  search honestly is that a round contains no hidden information, and the only
  thing enforcing that is the absence of a bag in the searchable state. Adding one
  would make a clairvoyant bot possible and would silently invalidate the balance
  sim, the negative-gap arm and the difficulty tiers at the same time.
- The balance, contrast and layout invariants are equally load-bearing. Changing a
  mode's rules means re-running the sweep, not editing the expectation.

## SPDX headers

Every source file under `src/` carries a three-line SPDX header. Keep it.
