import type { Response } from 'express';
import type {
  PresenceSnapshotItem,
  RealtimeEntity,
  RealtimeEventPayload,
} from '@shared/types.ts';
import type { AuthenticatedContext } from './auth.ts';

interface ClientConnection {
  id: string;
  userId: string;
  res: Response;
  connectedAt: number;
}

/**
 * In-process Server-Sent Events (SSE) hub providing:
 * 1. Instant live updates across all open tabs/users without page refresh
 * 2. Real-time Online / Offline presence tracking (WhatsApp-style)
 * 3. Instant WhatsApp-style chat messages, typing indicators, reactions & read/delivery ticks
 */
export class RealtimeHub {
  private connectionsByUser = new Map<string, Set<ClientConnection>>();
  private lastSeenMap = new Map<string, string>();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private connSeq = 1;

  constructor() {
    if (process.env.NODE_ENV !== 'test' && process.env.VITEST !== 'true') {
      this.heartbeatTimer = setInterval(() => {
        this.broadcastRaw(': ping\n\n');
      }, 25_000);
      this.heartbeatTimer.unref?.();
    }
  }

  isUserOnline(userId: string): boolean {
    const set = this.connectionsByUser.get(userId);
    return Boolean(set && set.size > 0);
  }

  getOnlineUserIds(): string[] {
    const ids: string[] = [];
    for (const [uid, set] of this.connectionsByUser.entries()) {
      if (set.size > 0) ids.push(uid);
    }
    return ids;
  }

  getLastSeen(userId: string): string | null {
    return this.lastSeenMap.get(userId) ?? null;
  }

  seedLastSeen(userId: string, iso: string | null): void {
    if (iso) this.lastSeenMap.set(userId, iso);
  }

  getPresenceSnapshot(allUserIds: string[]): PresenceSnapshotItem[] {
    return allUserIds.map((uid) => ({
      user_id: uid,
      is_online: this.isUserOnline(uid),
      last_seen_at: this.lastSeenMap.get(uid) ?? null,
    }));
  }

  /**
   * Registers an SSE stream for a user. Returns `{ becameOnline, unregister }`.
   */
  register(
    userId: string,
    res: Response,
    allUserIds: string[],
    onOfflineCallback?: (lastSeenIso: string) => void
  ): { becameOnline: boolean; unregister: () => void } {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const wasOnline = this.isUserOnline(userId);
    const conn: ClientConnection = {
      id: `sse-${this.connSeq++}`,
      userId,
      res,
      connectedAt: Date.now(),
    };

    let set = this.connectionsByUser.get(userId);
    if (!set) {
      set = new Set();
      this.connectionsByUser.set(userId, set);
    }
    set.add(conn);

    const becameOnline = !wasOnline;

    // Send initial connected snapshot to this client
    this.writeEvent(res, {
      type: 'connected',
      user_id: userId,
      presence: this.getPresenceSnapshot(allUserIds),
      timestamp: new Date().toISOString(),
    });

    if (becameOnline) {
      this.broadcastAll({
        type: 'presence:update',
        user_id: userId,
        is_online: true,
        last_seen_at: null,
      });
    }

    let closed = false;
    const unregister = () => {
      if (closed) return;
      closed = true;
      const userSet = this.connectionsByUser.get(userId);
      if (userSet) {
        userSet.delete(conn);
        if (userSet.size === 0) {
          this.connectionsByUser.delete(userId);
          const nowIso = new Date().toISOString();
          this.lastSeenMap.set(userId, nowIso);
          onOfflineCallback?.(nowIso);
          this.broadcastAll({
            type: 'presence:update',
            user_id: userId,
            is_online: false,
            last_seen_at: nowIso,
          });
        }
      }
    };

    return { becameOnline, unregister };
  }

  /**
   * Simulates presence for tests or explicit disconnect on logout.
   */
  disconnectUser(userId: string, onOfflineCallback?: (lastSeenIso: string) => void): void {
    const userSet = this.connectionsByUser.get(userId);
    if (!userSet) return;
    for (const conn of Array.from(userSet)) {
      try {
        conn.res.end();
      } catch {
        // ignore closed streams
      }
    }
    this.connectionsByUser.delete(userId);
    const nowIso = new Date().toISOString();
    this.lastSeenMap.set(userId, nowIso);
    onOfflineCallback?.(nowIso);
    this.broadcastAll({
      type: 'presence:update',
      user_id: userId,
      is_online: false,
      last_seen_at: nowIso,
    });
  }

  sendToUser(userId: string, payload: RealtimeEventPayload): void {
    const set = this.connectionsByUser.get(userId);
    if (!set || set.size === 0) return;
    const serialized = this.serializeEvent(payload);
    for (const conn of Array.from(set)) {
      try {
        conn.res.write(serialized);
      } catch {
        set.delete(conn);
      }
    }
  }

  sendToUsers(userIds: string[], payload: RealtimeEventPayload): void {
    const unique = new Set(userIds);
    for (const uid of unique) {
      this.sendToUser(uid, payload);
    }
  }

  broadcastAll(payload: RealtimeEventPayload): void {
    const serialized = this.serializeEvent(payload);
    this.broadcastRaw(serialized);
  }

  broadcastDataChange(
    entity: RealtimeEntity,
    action: string,
    ctx: AuthenticatedContext,
    summary: string
  ): void {
    this.broadcastAll({
      type: 'data:changed',
      entity,
      action,
      actor_user_id: ctx.userId,
      actor_name: ctx.fullName,
      summary,
      timestamp: new Date().toISOString(),
    });
  }

  private writeEvent(res: Response, payload: RealtimeEventPayload): void {
    try {
      res.write(this.serializeEvent(payload));
    } catch {
      // ignore broken pipe
    }
  }

  private serializeEvent(payload: RealtimeEventPayload): string {
    return `event: ${payload.type}\ndata: ${JSON.stringify(payload)}\n\n`;
  }

  private broadcastRaw(chunk: string): void {
    for (const set of this.connectionsByUser.values()) {
      for (const conn of Array.from(set)) {
        try {
          conn.res.write(chunk);
        } catch {
          set.delete(conn);
        }
      }
    }
  }

  dispose(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }
}
