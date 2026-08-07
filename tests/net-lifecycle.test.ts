// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Ben Richardson
//
// net-lifecycle.test.ts — live-P2P contract gate: ONE ROOM PER SESSION.
//
// This is the most valuable trivial test in the suite, and it looks like it asserts nothing. A
// rematch versions rounds INSIDE the living room; leaving and rejoining to deal a fresh deck hands
// back a dying room object, and moments later every peer is alone and hosting. In Sparklight that
// failure is worse than usual: the dealer is the only machine holding the deck, so a room that
// quietly stops forming does not look like a network error — it looks like a night where nobody's
// card ever arrives.
//
// The engine makes the trap throw. This pins that it still does, and pins the one-join invariant for
// a whole multi-round session. No transport, no relays, no browser.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const joinRoom = vi.fn();

vi.mock('trystero', () => {
  interface FakeRoom {
    makeAction: (name: string) => [ReturnType<typeof vi.fn>, (cb: unknown) => void];
    onPeerJoin: (cb: unknown) => void;
    onPeerLeave: (cb: unknown) => void;
    getPeers: () => Record<string, unknown>;
    leave: () => Promise<void>;
  }
  const make = (): FakeRoom => ({
    makeAction: () => [vi.fn(), () => {}],
    onPeerJoin: () => {},
    onPeerLeave: () => {},
    getPeers: () => ({}),
    leave: () => new Promise<void>((res) => setTimeout(res, 0)),
  });
  return {
    joinRoom: (...args: unknown[]) => {
      joinRoom(...args);
      return make();
    },
    selfId: 'self-peer',
  };
});

vi.mock('trystero/nostr', () => ({ getRelaySockets: () => ({}) }));

import { createNet, netStats, resetNetStats, roomAppId } from '@ben-gy/game-engine/net';

const APP = roomAppId('sparklight');
const CFG = { appId: APP, roomId: 'K7QM' };

describe('one join per session', () => {
  beforeEach(() => {
    resetNetStats();
    joinRoom.mockClear();
  });

  it('a whole multi-round session joins exactly once', async () => {
    const net = createNet(CFG);
    // Everything a Sparklight screen opens over the life of a room: the rematch lobby, the game's
    // own channel, and a debug watcher. None of them is a reason to touch the room again.
    net.channel('sl', () => {});
    net.onPeersChange(() => {});
    net.channel('sl', () => {});
    net.onPeersChange(() => {});

    expect(netStats().joins, 'a rematch must version rounds INSIDE the room').toBe(1);
    expect(joinRoom).toHaveBeenCalledTimes(1);

    await net.leave();
    expect(netStats().active).toEqual([]);
  });

  it('leaving and coming back later is one join each, not a leak', async () => {
    const a = createNet(CFG);
    await a.leave();
    const b = createNet(CFG);
    expect(netStats().joins).toBe(2);
    await b.leave();
  });
});

describe('the leave/rejoin trap fails loudly', () => {
  beforeEach(() => {
    resetNetStats();
    joinRoom.mockClear();
  });

  it('throws when the same room is rejoined while still tearing down', async () => {
    const net = createNet(CFG);
    const pending = net.leave();
    expect(() => createNet(CFG), 'the dying room was handed back in silence').toThrow(/tearing down/i);
    await pending;
    const again = createNet(CFG);
    expect(netStats().joins).toBe(2);
    await again.leave();
  });

  it('throws when the same room is joined twice concurrently', async () => {
    const net = createNet(CFG);
    expect(() => createNet(CFG)).toThrow(/already joined/i);
    expect(netStats().joins).toBe(1);
    await net.leave();
  });

  it('a DIFFERENT room on the same page is not blocked', async () => {
    const a = createNet(CFG);
    const b = createNet({ ...CFG, roomId: 'ZZ99' });
    expect(netStats().joins).toBe(2);
    await Promise.all([a.leave(), b.leave()]);
    expect(netStats().active).toEqual([]);
  });
});

describe('a net that was never left still holds its slot', () => {
  afterEach(() => resetNetStats());

  it('reports itself as active, so a stray second createNet is caught', () => {
    resetNetStats();
    createNet(CFG);
    expect(netStats().active).toEqual([`${APP}/K7QM`]);
  });
});

describe('the channel-name limit is enforced by the engine, not by hope', () => {
  afterEach(() => resetNetStats());

  it('a name over 12 bytes throws at the call site rather than failing on the wire', () => {
    resetNetStats();
    const net = createNet(CFG);
    expect(() => net.channel('sparklight-sync', () => {}), 'trystero hard-limits action names to 12 bytes').toThrow(
      /12 bytes/,
    );
    expect(() => net.channel('sl', () => {})).not.toThrow();
  });
});
