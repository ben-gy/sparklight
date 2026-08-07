// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Ben Richardson
//
// bus.ts — two in-memory stand-ins for the mesh, for PROTOCOL tests only.
//
//   `Bus`  implements the engine's `Net` well enough for rematch.ts and the lobby: a roster, an
//          elected host, and named channels that deliver to peers still in the room.
//   `Room` wires several `Session` objects to each other, because `Session` takes its whole transport
//          as `deps.send` — so a handful of them plus a queue IS the mesh.
//
// Neither models transport. The decisions under test (who deals, which log wins, whose hand is
// whose) have to be right before transport is interesting, and net-lifecycle.test.ts guards the
// transport itself.
//
// TWO THINGS THAT ARE NOT DETAILS.
//
// Delivery is QUEUED and drained FIFO, never a direct call: a message sent from inside a receive
// handler must land BEHIND the one being handled, which is what a channel does and what a function
// call does not. A protocol that only converges when it re-enters itself is not a protocol.
//
// The clock starts at a REALISTIC wall-clock value, not zero. `Session` compares `now()` against
// timestamps it has recorded, and a test clock starting at 0 makes "never heard from" and "heard
// from at the very beginning" indistinguishable — every silence check would pass for the wrong
// reason, and the same code against `Date.now()` would behave completely differently in the app.

import { vi } from 'vitest';
import type { Net, PeerId, Unsubscribe } from '@ben-gy/game-engine/net';
import { Session, type SessionInit, type Wire } from '../../src/session';

// ── the engine's Net, for rematch and lobby protocol tests ────────────────────────────────────────

interface ChannelEnvelope {
  from: PeerId;
  to?: PeerId | PeerId[];
  name: string;
  data: unknown;
}

class Member {
  channels = new Map<string, Set<(data: unknown, from: PeerId) => void>>();
  peerSubs = new Set<(peers: PeerId[]) => void>();
  constructor(readonly id: PeerId) {}
}

export class Bus {
  private members = new Map<PeerId, Member>();
  private queue: ChannelEnvelope[] = [];
  private hostId: PeerId | null = null;

  join(id: PeerId): Net {
    this.members.set(id, new Member(id));
    if (this.hostId === null) this.hostId = id;
    this.notifyRoster();
    return this.netFor(id);
  }

  leave(id: PeerId): void {
    this.members.delete(id);
    if (this.hostId === id) this.hostId = null;
    this.notifyRoster();
  }

  setHost(id: PeerId | null): void {
    this.hostId = id;
  }

  peers(): PeerId[] {
    return [...this.members.keys()].sort();
  }

  /** Post a message as if it came from `from`, for the stale/duplicate/forged cases. */
  inject(from: PeerId, name: string, data: unknown, to?: PeerId): void {
    this.queue.push({ from, to, name, data });
  }

  private notifyRoster(): void {
    const list = this.peers();
    for (const m of [...this.members.values()]) for (const cb of [...m.peerSubs]) cb(list);
  }

  flush(): void {
    let guard = 0;
    while (this.queue.length) {
      if (++guard > 2000) throw new Error('bus: message storm — the protocol did not converge');
      const e = this.queue.shift()!;
      const targets =
        e.to === undefined ? this.peers().filter((p) => p !== e.from) : Array.isArray(e.to) ? e.to : [e.to];
      for (const t of targets) {
        if (t === e.from) continue;
        const m = this.members.get(t);
        if (!m) continue;
        for (const h of [...(m.channels.get(e.name) ?? [])]) h(structuredClone(e.data), e.from);
      }
    }
  }

  private netFor(id: PeerId): Net {
    const bus = this;
    const me = (): Member => {
      const m = bus.members.get(id);
      if (!m) throw new Error(`bus: ${id} has left the room`);
      return m;
    };

    const net: Partial<Net> = {
      selfId: id,
      peers: () => bus.peers(),
      host: () => bus.hostId,
      isHost: () => bus.hostId === id,
      hostSettled: () => bus.hostId !== null,
      hostEpoch: () => 1,
      count: () => bus.peers().length,

      onPeersChange(cb: (peers: PeerId[]) => void): Unsubscribe {
        me().peerSubs.add(cb);
        return () => me().peerSubs.delete(cb);
      },

      channel<T>(name: string, onReceive: (data: T, from: PeerId) => void) {
        const set = me().channels.get(name) ?? new Set<(data: unknown, from: PeerId) => void>();
        me().channels.set(name, set);
        const h = onReceive as (data: unknown, from: PeerId) => void;
        set.add(h);
        const send = ((data: T, to?: PeerId | PeerId[]) => {
          if (!bus.members.has(id)) return;
          bus.queue.push({ from: id, to, name, data });
        }) as ((data: T, to?: PeerId | PeerId[]) => void) & { off: Unsubscribe };
        send.off = () => set.delete(h);
        return send;
      },

      ping: () => Promise.resolve(0),
      takeover: () => bus.setHost(id),
      leave: () => {
        bus.leave(id);
        return Promise.resolve();
      },
    };

    return net as Net;
  }
}

// ── a room of Sessions, for the netcode tests ─────────────────────────────────────────────────────

export interface Envelope {
  from: string;
  to?: string | string[];
  m: Wire;
}

/** Where the fake clock starts. Big enough to be a plausible `Date.now()`. See the header. */
export const T0 = 1_780_000_000_000;

export class Room {
  readonly sent: Envelope[] = [];
  readonly delivered: Array<{ to: string; from: string; m: Wire }> = [];
  /** Peers whose `onEnd` has fired — the results screen's only cue. */
  readonly ended = new Set<string>();

  private readonly sessions = new Map<string, Session>();
  private readonly queue: Envelope[] = [];
  private readonly live = new Set<string>();
  private readonly quiet = new Set<string>();
  private clock = T0;

  now(): number {
    return this.clock;
  }

  spawn(id: string, init: Omit<SessionInit, 'deps'>): Session {
    // Live BEFORE construction: a guest's constructor sends `need` the moment it exists.
    this.live.add(id);
    const s = new Session({
      ...init,
      deps: {
        send: (m, to) => {
          if (!this.live.has(id) || this.quiet.has(id)) return;
          const e: Envelope = { from: id, to, m: structuredClone(m) };
          this.queue.push(e);
          this.sent.push(e);
        },
        onChange: () => {},
        onEvents: () => {},
        onEnd: () => {
          this.ended.add(id);
        },
        now: () => this.clock,
      },
    });
    this.sessions.set(id, s);
    return s;
  }

  get(id: string): Session {
    const s = this.sessions.get(id);
    if (!s) throw new Error(`room: no session ${id}`);
    return s;
  }

  isLive(id: string): boolean {
    return this.live.has(id);
  }

  /** Still connected as far as anyone can tell, but nothing gets in or out. A phone in a lift. */
  isQuiet(id: string): boolean {
    return this.quiet.has(id);
  }

  /** The tab closed. Anything already queued is in flight; nothing after it is. */
  kill(id: string): void {
    this.live.delete(id);
    this.sessions.get(id)?.destroy();
  }

  /** Drop every message to AND from this peer, without any leave ever being observed. */
  silence(id: string): void {
    this.quiet.add(id);
  }

  restore(id: string): void {
    this.quiet.delete(id);
  }

  pump(): void {
    let n = 0;
    while (this.queue.length > 0) {
      if (++n > 800) throw new Error('room: message storm — the protocol did not converge');
      const e = this.queue.shift()!;
      const targets =
        e.to === undefined ? [...this.live].filter((p) => p !== e.from) : Array.isArray(e.to) ? e.to : [e.to];
      for (const t of targets) {
        if (t === e.from || !this.live.has(t) || this.quiet.has(t)) continue;
        const copy = structuredClone(e.m);
        this.delivered.push({ to: t, from: e.from, m: copy });
        this.get(t).receive(copy, e.from);
      }
    }
  }

  /** Move the clock AND the timer queue, delivering as we go. Bot turns land on `setTimeout`. */
  advance(ms: number, slice = 100): void {
    for (let t = 0; t < ms; t += slice) {
      this.clock += slice;
      vi.advanceTimersByTime(slice);
      this.pump();
    }
  }

  /** The same, plus the per-frame `tick()` the screen calls. Covers silence and stalls. */
  ticks(ms: number, slice = 250): void {
    for (let t = 0; t < ms; t += slice) {
      this.clock += slice;
      vi.advanceTimersByTime(slice);
      for (const id of [...this.live]) if (!this.quiet.has(id)) this.get(id).tick();
      this.pump();
    }
  }

  msgs(t: Wire['t']): Envelope[] {
    return this.sent.filter((e) => e.m.t === t);
  }

  destroyAll(): void {
    for (const s of this.sessions.values()) s.destroy();
  }
}
