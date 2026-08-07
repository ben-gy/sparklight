// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Ben Richardson
//
// rematch.test.ts — live-P2P contract gate #3, THE ROUND LIFECYCLE.
//
// A Sparklight room is a LOOP: lobby → night → results → lobby. So the round protocol has to decide
// three things and get all three byte-identical on every peer: who is in the crew, which seed the
// round runs on, and WHICH MODE is being played.
//
// The mode is the one that bites here. Vigil, Prism and Onyx build decks of 50, 60 and 55 cards, and
// the deck size is not a cosmetic difference: `endsAfter` is armed off it, a hint's meaning changes
// with the sixth suit, and a peer replaying the dealer's log against the wrong deck size fires the
// last round of the night ten plies early. A guest that rendered its OWN lobby pick as the round's
// mode would do exactly that, off the same seed, with no error anywhere. Hence: the host's opts,
// frozen into the start, and an unknown id off the wire goes through `modeOf()` rather than reaching
// the deck builder raw — a bare `MODES[id]` lookup RESOLVES for a prototype key and yields a Mode of
// undefined fields, which builds a plausible, wrong deck instead of throwing.
//
// The fake bus sits ABOVE trystero's room cache, so it structurally cannot contain the leave/rejoin
// defect — net-lifecycle.test.ts and host-election.test.ts guard the transport and the election, and
// neither substitutes for the other.

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRounds, type RoundInfo, type Rounds } from '@ben-gy/game-engine/rematch';
import { Bus } from './helpers/bus';
import { DEFAULT_MODE, MODES, modeOf, type Mode } from '../src/modes';
import { deckSizeOf } from '../src/session';

/** Exactly what a Sparklight lobby freezes into a round start: the dealer's mode. */
interface Opts {
  mode: string;
}

interface Peer {
  id: string;
  rounds: Rounds<Opts>;
  got: Array<RoundInfo<Opts>>;
}

let bus: Bus;
/** What peer 'a' — the host in every test but the promotion one — currently has selected. */
let hostPick: Opts;

function seat(id: string, own: Opts = { mode: 'vigil' }): Peer {
  const net = bus.join(id);
  const peer: Peer = { id, rounds: null as unknown as Rounds<Opts>, got: [] };
  peer.rounds = createRounds<Opts>({
    net,
    playerName: id.toUpperCase(),
    minPlayers: 2,
    // Every peer offers its OWN pick, exactly as the real lobby does. Only the host's may survive.
    roundOpts: () => (id === 'a' ? { ...hostPick } : { ...own }),
    onRound: (info) => peer.got.push(info),
  });
  return peer;
}

function tick(ms: number): void {
  for (let t = 0; t < ms; t += 250) {
    vi.advanceTimersByTime(250);
    bus.flush();
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  // Deterministic but NOT constant: the engine mints each round's seed from Math.random, so a fixed
  // value would hand every round the same seed and quietly fake the "new seed" assertion.
  let r = 0.11;
  vi.spyOn(Math, 'random').mockImplementation(() => (r = (r + 0.37) % 1));
  bus = new Bus();
  hostPick = { mode: 'prism' };
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a rematch is a new night inside the SAME room', () => {
  it('both peers vote → exactly one round, one seed, one roster, one dealer', () => {
    const a = seat('a');
    const b = seat('b');
    bus.flush();
    tick(5000);

    a.rounds.vote();
    b.rounds.vote();
    bus.flush();

    expect(a.got, 'the host did not start a round at all').toHaveLength(1);
    expect(b.got, 'the guest never learned the night began').toHaveLength(1);
    expect(a.got[0].seed, 'two seeds means two different opening seats').toBe(b.got[0].seed);
    expect(a.got[0].round).toBe(b.got[0].round);
    expect(
      a.got[0].players.map((p) => p.id),
      'the crew must be frozen by the host, not re-derived per peer',
    ).toEqual(b.got[0].players.map((p) => p.id));
    expect(
      [a.got[0].isHost, b.got[0].isHost].filter(Boolean),
      'exactly one peer may hold the deck',
    ).toHaveLength(1);
    expect(a.got[0].seated && b.got[0].seated, 'both voters must be in the crew').toBe(true);
  });

  it('round two is a NEW seed and the SAME crew', () => {
    const a = seat('a');
    const b = seat('b');
    bus.flush();
    tick(5000);
    a.rounds.vote();
    b.rounds.vote();
    bus.flush();

    a.rounds.finish();
    b.rounds.finish();
    tick(5000);
    a.rounds.vote();
    b.rounds.vote();
    bus.flush();

    expect(a.got, 'the rematch never started').toHaveLength(2);
    expect(a.got[1].round, 'round numbers must be consecutive').toBe(a.got[0].round + 1);
    expect(a.got[1].seed, 'a repeated seed replays the identical night').not.toBe(a.got[0].seed);
    expect(a.got[1].players.map((p) => p.id)).toEqual(b.got[1].players.map((p) => p.id));
  });
});

describe('the MODE travels frozen, because the deck is built from it', () => {
  it('the host’s pick is what every peer receives, not each peer’s own', () => {
    hostPick = { mode: 'onyx' };
    const a = seat('a');
    const b = seat('b', { mode: 'vigil' });
    const c = seat('c', { mode: 'prism' });
    bus.flush();
    tick(5000);
    a.rounds.vote();
    b.rounds.vote();
    c.rounds.vote();
    bus.flush();

    for (const p of [a, b, c]) {
      expect(p.got, `${p.id} did not start`).toHaveLength(1);
      expect(p.got[0].opts?.mode, `${p.id} built its own deck instead of the host’s`).toBe('onyx');
      expect(deckSizeOf(modeOf(p.got[0].opts?.mode)), `${p.id} would deal from the wrong-sized deck`).toBe(55);
    }
  });

  it('the lobby shows the HOST’s mode before the round starts, never the guest’s own', () => {
    hostPick = { mode: 'onyx' };
    const a = seat('a');
    const b = seat('b', { mode: 'vigil' });
    bus.flush();
    tick(5000);

    const shown = b.rounds.state().hostOpts;
    expect(shown?.mode, 'a guest must not render its own pick as the room’s').toBe('onyx');
    // The point of the line above: b's own answer is different.
    expect(shown?.mode).not.toBe('vigil');
    void a;
  });

  it('an unknown mode id off the wire falls back through modeOf(), never reaching the deck raw', () => {
    hostPick = { mode: 'prism' };
    const a = seat('a');
    const b = seat('b');
    bus.flush();
    tick(5000);
    a.rounds.vote();
    b.rounds.vote();
    bus.flush();
    const first = b.got[0];

    // A host on a build that renamed a mode — or a prototype key, which is the nastier case because
    // `MODES[id]` RESOLVES for it. Sent as a genuine start for the next round from the elected host.
    bus.inject(
      'a',
      'rs',
      {
        round: first.round + 1,
        seed: 4242,
        roster: first.players.map((p) => ({ id: p.id, name: p.name })),
        opts: { mode: 'constructor' },
      },
      'b',
    );
    bus.flush();

    expect(b.got, 'an odd mode id is not a reason to hang — the start must still be honoured').toHaveLength(2);
    const raw = b.got[1].opts?.mode;
    expect(raw).toBe('constructor');

    const bare = (MODES as Record<string, Mode | undefined>)[raw];
    expect(bare, 'a bare MODES[id] lookup RESOLVES for a prototype key — that is why the guard exists').toBeDefined();
    expect(bare!.sixth, 'and hands the deck builder a Mode with undefined fields').toBeUndefined();

    const safe = modeOf(raw);
    expect(safe.id, 'an unknown mode must fall back to a real one, not vanish').toBe(DEFAULT_MODE);
    expect(deckSizeOf(safe), 'the fallback must build a deck a night can actually be played from').toBe(50);
  });
});

describe('the room survives people coming and going', () => {
  it('a peer that leaves is dropped from the crew rather than deadlocking it', () => {
    const a = seat('a');
    const b = seat('b');
    const c = seat('c');
    bus.flush();
    tick(5000);

    a.rounds.vote();
    b.rounds.vote();
    c.rounds.vote();
    bus.flush();
    expect(a.got[0].players, 'all three should have played the first night').toHaveLength(3);

    a.rounds.finish();
    b.rounds.finish();
    bus.leave('c');
    tick(5000);

    a.rounds.vote();
    b.rounds.vote();
    bus.flush();
    expect(a.got, 'a departed crewmate held the whole room hostage').toHaveLength(2);
    expect(a.got[1].players.map((p) => p.id), 'the leaver must not be seated in absentia').toEqual(['a', 'b']);
  });

  it('a promoted host can run the next night: no tally inherited, but the right round number', () => {
    const a = seat('a');
    const b = seat('b', { mode: 'onyx' });
    const c = seat('c', { mode: 'vigil' });
    bus.flush();
    tick(5000);
    a.rounds.vote();
    b.rounds.vote();
    c.rounds.vote();
    bus.flush();
    expect(a.got[0].isHost).toBe(true);

    a.rounds.finish();
    b.rounds.finish();
    c.rounds.finish();
    bus.leave('a');
    bus.setHost('b');
    tick(5000);

    expect(b.rounds.state().round, 'the promoted host must still know which round the room played').toBe(1);

    b.rounds.vote();
    c.rounds.vote();
    bus.flush();

    expect(b.got, 'the promoted peer could not start the next round').toHaveLength(2);
    expect(b.got[1].isHost, 'the promoted peer must be the one dealing now').toBe(true);
    expect(c.got, 'the survivor never got the new dealer’s start').toHaveLength(2);
    expect(b.got[1].seed).toBe(c.got[1].seed);
    expect(b.got[1].round, 'the round number must move forward across a promotion').toBe(2);
    expect(
      c.got[1].opts?.mode,
      'the new host’s pick is the room’s pick — c must not keep playing the old host’s',
    ).toBe('onyx');
  });

  it('a peer connecting MID-round lands unseated, and is seated the following one', () => {
    const a = seat('a');
    const b = seat('b');
    bus.flush();
    tick(5000);
    a.rounds.vote();
    b.rounds.vote();
    bus.flush();

    const c = seat('c');
    bus.flush();

    expect(c.got, 'a mid-round joiner must still be told a night is in progress').toHaveLength(1);
    expect(c.got[0].round).toBe(a.got[0].round);
    expect(
      c.got[0].seated,
      'a peer outside the frozen crew must be unseated, not handed a seat that holds no cards',
    ).toBe(false);
    expect(c.got[0].players.map((p) => p.id)).toEqual(['a', 'b']);

    a.rounds.finish();
    b.rounds.finish();
    tick(5000);
    a.rounds.vote();
    b.rounds.vote();
    c.rounds.vote();
    bus.flush();

    expect(c.got, 'the spectator must get into the NEXT night').toHaveLength(2);
    expect(c.got[1].seated, 'an unseated peer that readies up is excluded for the life of the room').toBe(true);
    expect(a.got[1].players.map((p) => p.id), 'every peer must agree on the enlarged crew').toEqual(['a', 'b', 'c']);
  });
});

describe('a stale start cannot rewind a room', () => {
  it('a duplicate start for the round already playing is ignored', () => {
    const a = seat('a');
    const b = seat('b');
    bus.flush();
    tick(5000);
    a.rounds.vote();
    b.rounds.vote();
    bus.flush();
    const first = b.got[0];

    bus.inject(
      'a',
      'rs',
      {
        round: first.round,
        seed: 999999,
        roster: first.players.map((p) => ({ id: p.id, name: p.name })),
        opts: { mode: 'onyx' },
      },
      'b',
    );
    bus.flush();

    expect(b.got, 'a duplicate start must not begin a second night').toHaveLength(1);
    expect(b.got[0].seed, 'a re-delivered start must not swap the deck out from under a live night').toBe(first.seed);
    expect(b.got[0].opts?.mode).toBe(first.opts?.mode);
  });

  it('a start for a round already PLAYED never rewinds the number, and no peer plays a round twice', () => {
    const a = seat('a');
    const b = seat('b');
    bus.flush();
    tick(5000);
    a.rounds.vote();
    b.rounds.vote();
    bus.flush();
    a.rounds.finish();
    b.rounds.finish();
    tick(5000);
    a.rounds.vote();
    b.rounds.vote();
    bus.flush();
    expect(b.rounds.state().round).toBe(2);

    bus.inject(
      'a',
      'rs',
      {
        round: 1,
        seed: 111111,
        roster: b.got[0].players.map((p) => ({ id: p.id, name: p.name })),
        opts: { mode: 'vigil' },
      },
      'b',
    );
    bus.flush();

    expect(b.got, 'a late start for a finished round restarted the room').toHaveLength(2);
    expect(b.rounds.state().round, 'the round number went BACKWARDS').toBe(2);
    const numbers = b.got.map((g) => g.round);
    expect(numbers, 'no peer may run the same round twice').toEqual([...new Set(numbers)]);
    expect(numbers).toEqual([1, 2]);
  });
});

describe('the game’s own channels do not collide with the engine’s', () => {
  // The engine reserves 'rv', 'rs', 'rq' and 'rk' inside this very protocol. A game channel sharing
  // one of those names would feed Sparklight's `sync` and `act` messages straight into the rematch
  // state machine — and trystero hard-limits an action name to 12 bytes, which the engine turns into
  // a throw rather than a silent truncation.
  const scan = (src: string): string[] =>
    [...src.matchAll(/\.channel<[^>]*>\('([^']+)'/g)].map((m) => m[1]);

  const gameChannels = (): string[] => {
    const dir = join(process.cwd(), 'src');
    const out: string[] = [];
    for (const f of readdirSync(dir)) {
      if (f.endsWith('.ts')) out.push(...scan(readFileSync(join(dir, f), 'utf8')));
    }
    return out;
  };

  it('the engine still reserves exactly four names', () => {
    const reserved = scan(readFileSync(join(process.cwd(), 'node_modules/@ben-gy/game-engine/src/rematch.ts'), 'utf8'));
    expect(reserved, 'the engine channel scan found nothing — the regex has rotted').toEqual([
      'rv',
      'rs',
      'rq',
      'rk',
    ]);
  });

  it('every channel Sparklight opens is short enough and unreserved', () => {
    const reserved = ['rv', 'rs', 'rq', 'rk'];
    for (const name of gameChannels()) {
      expect(name.length, `channel "${name}" exceeds trystero's 12-byte action-name limit`).toBeLessThanOrEqual(12);
      expect(reserved, `channel "${name}" collides with a reserved engine channel`).not.toContain(name);
    }
  });
});
