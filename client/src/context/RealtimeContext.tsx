import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type {
  ChatContact,
  RealtimeEntity,
  RealtimeEventPayload,
} from '@shared/types.ts';
import { apiRequest, getStoredToken, resolveApiUrl } from '../lib/api.ts';
import { useAuth } from './AuthContext.tsx';
import { useToast } from '../components/UiPrimitives.tsx';

export interface PresenceState {
  is_online: boolean;
  last_seen_at: string | null;
}

type DataChangeListener = (event: Extract<RealtimeEventPayload, { type: 'data:changed' }>) => void;
type ChatEventListener = (
  event: Extract<
    RealtimeEventPayload,
    { type: 'chat:message' | 'chat:typing' | 'chat:status' | 'chat:reaction' }
  >
) => void;

interface RealtimeContextValue {
  connected: boolean;
  presenceMap: Record<string, PresenceState>;
  onlineCount: number;
  unreadChatCount: number;
  typingFromUsers: Record<string, boolean>;
  lastUpdateBanner: { summary: string; actor_name: string; timestamp: string } | null;
  setUnreadChatCount: React.Dispatch<React.SetStateAction<number>>;
  refreshUnreadCount: () => Promise<void>;
  subscribeDataChange: (entities: RealtimeEntity[], listener: DataChangeListener) => () => void;
  subscribeChatEvents: (listener: ChatEventListener) => () => void;
}

const RealtimeContext = createContext<RealtimeContextValue | null>(null);

export function RealtimeProvider({ children }: { children: React.ReactNode }) {
  const { user, refreshMe } = useAuth();
  const { pushToast } = useToast();

  const [connected, setConnected] = useState(false);
  const [presenceMap, setPresenceMap] = useState<Record<string, PresenceState>>({});
  const [unreadChatCount, setUnreadChatCount] = useState(0);
  const [typingFromUsers, setTypingFromUsers] = useState<Record<string, boolean>>({});
  const [lastUpdateBanner, setLastUpdateBanner] = useState<{
    summary: string;
    actor_name: string;
    timestamp: string;
  } | null>(null);

  const dataListenersRef = useRef<
    Array<{ entities: Set<RealtimeEntity>; listener: DataChangeListener }>
  >([]);
  const chatListenersRef = useRef<Set<ChatEventListener>>(new Set());
  const typingTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  const refreshUnreadCount = useCallback(async () => {
    if (!getStoredToken()) return;
    try {
      const res = await apiRequest<{ data: ChatContact[]; total_unread: number }>('/api/chat/contacts');
      setUnreadChatCount(res.total_unread);
    } catch {
      // ignore if not authenticated
    }
  }, []);

  const subscribeDataChange = useCallback(
    (entities: RealtimeEntity[], listener: DataChangeListener) => {
      const entry = { entities: new Set(entities), listener };
      dataListenersRef.current.push(entry);
      return () => {
        dataListenersRef.current = dataListenersRef.current.filter((e) => e !== entry);
      };
    },
    []
  );

  const subscribeChatEvents = useCallback((listener: ChatEventListener) => {
    chatListenersRef.current.add(listener);
    return () => {
      chatListenersRef.current.delete(listener);
    };
  }, []);

  useEffect(() => {
    if (!user) {
      setConnected(false);
      setPresenceMap({});
      setUnreadChatCount(0);
      setTypingFromUsers({});
      return;
    }

    void refreshUnreadCount();

    const token = getStoredToken();
    if (!token) return;

    let es: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;

    const connect = () => {
      if (disposed) return;
      const latestToken = getStoredToken();
      if (!latestToken) return;

      const url = resolveApiUrl(`/api/realtime/stream?token=${encodeURIComponent(latestToken)}`);
      es = new EventSource(url);

      es.addEventListener('connected', (ev) => {
        setConnected(true);
        try {
          const payload = JSON.parse((ev as MessageEvent).data) as Extract<
            RealtimeEventPayload,
            { type: 'connected' }
          >;
          const nextMap: Record<string, PresenceState> = {};
          for (const p of payload.presence) {
            nextMap[p.user_id] = { is_online: p.is_online, last_seen_at: p.last_seen_at };
          }
          setPresenceMap(nextMap);
        } catch {
          // ignore malformed payload
        }
      });

      es.addEventListener('presence:update', (ev) => {
        try {
          const payload = JSON.parse((ev as MessageEvent).data) as Extract<
            RealtimeEventPayload,
            { type: 'presence:update' }
          >;
          setPresenceMap((prev) => ({
            ...prev,
            [payload.user_id]: {
              is_online: payload.is_online,
              last_seen_at: payload.last_seen_at,
            },
          }));
        } catch {
          // ignore
        }
      });

      es.addEventListener('data:changed', (ev) => {
        try {
          const payload = JSON.parse((ev as MessageEvent).data) as Extract<
            RealtimeEventPayload,
            { type: 'data:changed' }
          >;
          setLastUpdateBanner({
            summary: payload.summary,
            actor_name: payload.actor_name,
            timestamp: payload.timestamp,
          });

          for (const entry of dataListenersRef.current) {
            if (entry.entities.has(payload.entity)) {
              entry.listener(payload);
            }
          }

          if (
            payload.entity === 'profile' ||
            payload.entity === 'users' ||
            payload.entity === 'settings'
          ) {
            void refreshMe();
          }

          // Subtle live notification when ANOTHER user updates shared data
          if (payload.actor_user_id !== user.user_id) {
            pushToast({
              type: 'info',
              mode: 'toast',
              title: `Pembaruan · ${payload.actor_name}`,
              description: payload.summary,
            });
          }
        } catch {
          // ignore
        }
      });

      const forwardChat = (ev: Event) => {
        try {
          const payload = JSON.parse((ev as MessageEvent).data) as Extract<
            RealtimeEventPayload,
            { type: 'chat:message' | 'chat:typing' | 'chat:status' | 'chat:reaction' }
          >;

          if (payload.type === 'chat:typing') {
            const fromId = payload.from_user_id;
            if (typingTimersRef.current[fromId]) {
              clearTimeout(typingTimersRef.current[fromId]);
            }
            setTypingFromUsers((prev) => ({ ...prev, [fromId]: payload.is_typing }));
            if (payload.is_typing) {
              typingTimersRef.current[fromId] = setTimeout(() => {
                setTypingFromUsers((prev) => ({ ...prev, [fromId]: false }));
              }, 3500);
            }
          }

          if (payload.type === 'chat:message') {
            if (payload.message.recipient_id === user.user_id) {
              setUnreadChatCount((c) => c + 1);
              if (!window.location.pathname.startsWith('/chat')) {
                const preview =
                  payload.message.message_type === 'voice'
                    ? 'Pesan suara (VN)'
                    : payload.message.message_type === 'image'
                      ? 'Mengirim gambar'
                      : payload.message.message_type === 'file'
                        ? `Lampiran: ${payload.message.attachment?.file_name || 'File'}`
                        : payload.message.content;
                pushToast({
                  type: 'info',
                  mode: 'toast',
                  title: `Pesan baru dari ${payload.message.sender_name}`,
                  description: preview.slice(0, 80),
                });
              }
            }
          }

          for (const listener of chatListenersRef.current) {
            listener(payload);
          }
        } catch {
          // ignore
        }
      };

      es.addEventListener('chat:message', forwardChat);
      es.addEventListener('chat:typing', forwardChat);
      es.addEventListener('chat:status', forwardChat);
      es.addEventListener('chat:reaction', forwardChat);

      es.onerror = () => {
        setConnected(false);
        es?.close();
        es = null;
        if (!disposed) {
          reconnectTimer = setTimeout(connect, 3000);
        }
      };
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      es?.close();
      Object.values(typingTimersRef.current).forEach(clearTimeout);
    };
  }, [user?.user_id, pushToast, refreshMe, refreshUnreadCount]);

  const onlineCount = Object.values(presenceMap).filter((p) => p.is_online).length;

  return (
    <RealtimeContext.Provider
      value={{
        connected,
        presenceMap,
        onlineCount,
        unreadChatCount,
        typingFromUsers,
        lastUpdateBanner,
        setUnreadChatCount,
        refreshUnreadCount,
        subscribeDataChange,
        subscribeChatEvents,
      }}
    >
      {children}
    </RealtimeContext.Provider>
  );
}

export function useRealtime(): RealtimeContextValue {
  const ctx = useContext(RealtimeContext);
  if (!ctx) throw new Error('useRealtime harus digunakan di dalam RealtimeProvider');
  return ctx;
}

/**
 * Convenience hook: automatically invokes `onRefresh` whenever any listed entity changes
 * in real time (without needing a manual page refresh).
 */
export function useRealtimeData(entities: RealtimeEntity[], onRefresh: () => void) {
  const { subscribeDataChange } = useRealtime();
  const cbRef = useRef(onRefresh);
  cbRef.current = onRefresh;
  const key = entities.join(',');

  useEffect(() => {
    const list = key.split(',').filter(Boolean) as RealtimeEntity[];
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsub = subscribeDataChange(list, () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        cbRef.current();
      }, 220);
    });
    return () => {
      unsub();
      if (timer) clearTimeout(timer);
    };
  }, [key, subscribeDataChange]);
}
