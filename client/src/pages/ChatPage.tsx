import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  CheckCheck,
  Download,
  FileText,
  Image as ImageIcon,
  Mic,
  Paperclip,
  Pause,
  Play,
  Search,
  Send,
  Smile,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import {
  ROLE_LABELS,
  type ChatContact,
  type ChatDeliveryStatus,
  type ChatMessage,
  type PaginatedResponse,
} from '@shared/types.ts';
import { apiRequest, ApiError, buildAuthedFileUrl } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useRealtime } from '../context/RealtimeContext.tsx';
import {
  formatPresenceLabel,
  Modal,
  UserAvatar,
  useToast,
} from '../components/UiPrimitives.tsx';

const EMOJI_CATEGORIES: Array<{ label: string; items: string[] }> = [
  {
    label: 'Ekspresi',
    items: ['😀', '😃', '😄', '😁', '😆', '😊', '🙂', '😉', '😍', '🥳', '😎', '🤔', '😅', '😂', '😭', '🙏'],
  },
  {
    label: 'Gestur & Kerja',
    items: ['👍', '👎', '👌', '🤝', '👏', '💪', '✍️', '✅', '❌', '⚠️', '📌', '🔥', '⭐', '💯', '🚀', '⏰'],
  },
  {
    label: 'Kue & Operasional',
    items: ['🧀', '🍰', '🧁', '🎂', '🍪', '📦', '🚚', '🧾', '📋', '🧊', '🏭', '🎉', '❤️', '🧡', '💚', '💙'],
  },
];

const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '🙏', '🔥'];

function formatMsgTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
}

function formatMsgDateLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const today = new Date().toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta' });
  const target = d.toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta' });
  if (today === target) return 'Hari Ini';
  const yesterday = new Date(Date.now() - 86400_000).toLocaleDateString('id-ID', {
    timeZone: 'Asia/Jakarta',
  });
  if (yesterday === target) return 'Kemarin';
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  }).format(d);
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function DeliveryTicks({ status }: { status: ChatDeliveryStatus }) {
  if (status === 'read') {
    return (
      <span title="Dibaca (Ceklis 2 Biru)" className="inline-flex text-sky-500">
        <CheckCheck className="h-3.5 w-3.5" />
      </span>
    );
  }
  if (status === 'delivered') {
    return (
      <span title="Tersampaikan · Penerima Online (Ceklis 2)" className="inline-flex text-stone-500">
        <CheckCheck className="h-3.5 w-3.5" />
      </span>
    );
  }
  return (
    <span title="Terkirim · Penerima Offline (Ceklis 1)" className="inline-flex text-stone-400">
      <Check className="h-3.5 w-3.5" />
    </span>
  );
}

function VoiceNoteBubble({ url, durationSec, isMine }: { url: string; durationSec?: number | null; isMine: boolean }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [currentSec, setCurrentSec] = useState(0);
  const [totalSec, setTotalSec] = useState(durationSec ?? 0);

  const authedUrl = useMemo(() => buildAuthedFileUrl(url), [url]);

  const togglePlay = () => {
    const el = audioRef.current;
    if (!el) return;
    if (playing) {
      el.pause();
      setPlaying(false);
    } else {
      void el.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
    }
  };

  return (
    <div className="flex min-w-[210px] items-center gap-2.5 py-1">
      <audio
        ref={audioRef}
        src={authedUrl}
        preload="metadata"
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) setTotalSec(Math.round(d));
        }}
        onTimeUpdate={(e) => {
          const el = e.currentTarget;
          setCurrentSec(el.currentTime);
          if (el.duration > 0 && Number.isFinite(el.duration)) {
            setProgress((el.currentTime / el.duration) * 100);
          }
        }}
        onEnded={() => {
          setPlaying(false);
          setProgress(0);
          setCurrentSec(0);
        }}
      />
      <button
        type="button"
        onClick={togglePlay}
        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition ${
          isMine
            ? 'bg-emerald-600 text-white hover:bg-emerald-700'
            : 'bg-stone-800 text-amber-50 hover:bg-stone-700'
        }`}
        aria-label={playing ? 'Jeda pesan suara' : 'Putar pesan suara'}
      >
        {playing ? <Pause className="h-4 w-4" /> : <Play className="ml-0.5 h-4 w-4" />}
      </button>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <Mic className="h-3 w-3 shrink-0 text-emerald-700" />
          <span className="text-[11px] font-bold text-stone-700">Voice Note</span>
        </div>
        <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-stone-300/70">
          <div
            className="h-full rounded-full bg-emerald-600 transition-all"
            style={{ width: `${Math.min(progress, 100)}%` }}
          />
        </div>
        <div className="mt-1 flex justify-between font-mono text-[10px] text-stone-500">
          <span>{formatDuration(playing ? currentSec : totalSec)}</span>
          <a
            href={buildAuthedFileUrl(url, true)}
            className="hover:underline"
            title="Unduh Voice Note"
          >
            Unduh
          </a>
        </div>
      </div>
    </div>
  );
}

export function ChatPage() {
  const { user } = useAuth();
  const { pushToast } = useToast();
  const {
    presenceMap,
    typingFromUsers,
    subscribeChatEvents,
    subscribeDataChange,
    setUnreadChatCount,
  } = useRealtime();

  const [contacts, setContacts] = useState<ChatContact[]>([]);
  const [contactSearch, setContactSearch] = useState('');
  const [contactFilter, setContactFilter] = useState<'all' | 'online' | 'unread'>('all');
  const [selectedPeerId, setSelectedPeerId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [msgPage, setMsgPage] = useState(1);
  const [msgTotalPages, setMsgTotalPages] = useState(1);
  const [loadingMsgs, setLoadingMsgs] = useState(false);

  // Composer state
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [pendingFile, setPendingFile] = useState<{
    file: File;
    previewUrl: string | null;
    isImage: boolean;
  } | null>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [reactPickerMsgId, setReactPickerMsgId] = useState<string | null>(null);

  // Voice Note recording state
  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const recordSecondsRef = useRef(0);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const typingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTypingSentRef = useRef<number>(0);

  const loadContacts = useCallback(async () => {
    try {
      const res = await apiRequest<{ data: ChatContact[]; total_unread: number }>('/api/chat/contacts');
      setContacts(res.data);
      setUnreadChatCount(res.total_unread);
    } catch {
      // ignore
    }
  }, [setUnreadChatCount]);

  const markPeerRead = useCallback(async (peerId: string) => {
    try {
      await apiRequest(`/api/chat/messages/${peerId}/read`, { method: 'POST' });
      setContacts((prev) => {
        const next = prev.map((c) => (c.user_id === peerId ? { ...c, unread_count: 0 } : c));
        setUnreadChatCount(next.reduce((s, c) => s + c.unread_count, 0));
        return next;
      });
    } catch {
      // ignore
    }
  }, [setUnreadChatCount]);

  const loadMessages = useCallback(
    async (peerId: string, page = 1, prepend = false) => {
      setLoadingMsgs(true);
      try {
        const res = await apiRequest<PaginatedResponse<ChatMessage>>(
          `/api/chat/messages/${peerId}?page=${page}&pageSize=35`
        );
        setMsgPage(res.page);
        setMsgTotalPages(res.totalPages);
        if (prepend) {
          setMessages((prev) => [...res.data, ...prev]);
        } else {
          setMessages(res.data);
          setTimeout(() => messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' }), 60);
        }
        void markPeerRead(peerId);
      } finally {
        setLoadingMsgs(false);
      }
    },
    [markPeerRead]
  );

  useEffect(() => {
    void loadContacts();
  }, [loadContacts]);

  // Refresh contacts if users/profiles change
  useEffect(() => {
    return subscribeDataChange(['users', 'profile'], () => {
      void loadContacts();
    });
  }, [subscribeDataChange, loadContacts]);

  useEffect(() => {
    if (selectedPeerId) {
      void loadMessages(selectedPeerId, 1, false);
    }
  }, [selectedPeerId, loadMessages]);

  // Live SSE chat events
  useEffect(() => {
    return subscribeChatEvents((ev) => {
      if (ev.type === 'chat:message') {
        const msg = ev.message;
        const peerId = msg.sender_id === user?.user_id ? msg.recipient_id : msg.sender_id;

        if (selectedPeerId === peerId) {
          setMessages((prev) => {
            if (prev.some((m) => m.id === msg.id)) return prev;
            return [...prev, msg];
          });
          setTimeout(() => messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' }), 40);
          if (msg.recipient_id === user?.user_id) {
            void markPeerRead(peerId);
          }
        }
        void loadContacts();
      } else if (ev.type === 'chat:status') {
        const idSet = new Set(ev.message_ids);
        setMessages((prev) =>
          prev.map((m) =>
            idSet.has(m.id)
              ? {
                  ...m,
                  status: ev.status,
                  delivered_at: m.delivered_at || ev.timestamp,
                  read_at: ev.status === 'read' ? ev.timestamp : m.read_at,
                }
              : m
          )
        );
        setContacts((prev) =>
          prev.map((c) =>
            c.last_message && idSet.has(c.last_message.id)
              ? { ...c, last_message: { ...c.last_message, status: ev.status } }
              : c
          )
        );
      } else if (ev.type === 'chat:reaction') {
        setMessages((prev) =>
          prev.map((m) => (m.id === ev.message_id ? { ...m, reactions: ev.reactions } : m))
        );
      }
    });
  }, [subscribeChatEvents, selectedPeerId, user?.user_id, loadContacts, markPeerRead]);

  // Merge live presence into contacts
  const enrichedContacts = useMemo(() => {
    const q = contactSearch.trim().toLowerCase();
    return contacts
      .map((c) => {
        const live = presenceMap[c.user_id];
        return {
          ...c,
          is_online: live ? live.is_online : c.is_online,
          last_seen_at: live ? (live.last_seen_at ?? c.last_seen_at) : c.last_seen_at,
        };
      })
      .filter(
        (c) =>
          !q ||
          c.full_name.toLowerCase().includes(q) ||
          c.email.toLowerCase().includes(q) ||
          (c.department ?? '').toLowerCase().includes(q) ||
          c.roles.some((r) => ROLE_LABELS[r].toLowerCase().includes(q))
      );
  }, [contacts, presenceMap, contactSearch]);

  const activePeer = useMemo(
    () => enrichedContacts.find((c) => c.user_id === selectedPeerId) ?? null,
    [enrichedContacts, selectedPeerId]
  );

  const sendTypingSignal = (isTyping: boolean) => {
    if (!selectedPeerId) return;
    void apiRequest('/api/chat/typing', {
      method: 'POST',
      body: { to_user_id: selectedPeerId, is_typing: isTyping },
    }).catch(() => {});
  };

  const handleTextChange = (val: string) => {
    setText(val);
    if (!selectedPeerId) return;
    const now = Date.now();
    if (now - lastTypingSentRef.current > 1200) {
      lastTypingSentRef.current = now;
      sendTypingSignal(true);
    }
    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
    typingTimeoutRef.current = setTimeout(() => {
      sendTypingSignal(false);
    }, 2200);
  };

  const fileToBase64 = (blob: Blob): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Gagal membaca file'));
      reader.readAsDataURL(blob);
    });

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!selectedPeerId || sending) return;
    const trimmed = text.trim();
    if (!trimmed && !pendingFile) return;

    setSending(true);
    sendTypingSignal(false);
    setEmojiOpen(false);
    try {
      let body: Record<string, unknown> = {
        recipient_id: selectedPeerId,
        message_type: 'text',
        content: trimmed,
      };
      if (pendingFile) {
        const b64 = await fileToBase64(pendingFile.file);
        body = {
          recipient_id: selectedPeerId,
          message_type: pendingFile.isImage ? 'image' : 'file',
          content: trimmed,
          file_name: pendingFile.file.name,
          mime_type: pendingFile.file.type || 'application/octet-stream',
          file_data_base64: b64,
        };
      }

      const created = await apiRequest<ChatMessage>('/api/chat/messages', {
        method: 'POST',
        body,
      });
      setMessages((prev) => (prev.some((m) => m.id === created.id) ? prev : [...prev, created]));
      setText('');
      if (pendingFile?.previewUrl) URL.revokeObjectURL(pendingFile.previewUrl);
      setPendingFile(null);
      setTimeout(() => messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' }), 40);
      void loadContacts();
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal mengirim pesan',
        description: err instanceof ApiError ? err.message : 'Coba lagi',
      });
    } finally {
      setSending(false);
    }
  };

  const handlePickFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      pushToast({
        type: 'error',
        title: 'File terlalu besar',
        description: 'Ukuran lampiran maksimal 10 MB.',
      });
      return;
    }
    const isImage = file.type.startsWith('image/');
    setPendingFile({
      file,
      previewUrl: isImage ? URL.createObjectURL(file) : null,
      isImage,
    });
  };

  // Voice Note (VN) Recorder
  const startRecording = async () => {
    if (!selectedPeerId) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      pushToast({
        type: 'error',
        title: 'Mikrofon tidak didukung',
        description: 'Browser Anda tidak mendukung perekaman audio (Voice Note).',
      });
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : 'audio/ogg';
      const mr = new MediaRecorder(stream, { mimeType });
      audioChunksRef.current = [];
      recordSecondsRef.current = 0;
      setRecordSeconds(0);

      mr.ondataavailable = (ev) => {
        if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };
      mr.start(200);
      mediaRecorderRef.current = mr;
      setRecording(true);
      sendTypingSignal(true);

      recordTimerRef.current = setInterval(() => {
        recordSecondsRef.current += 1;
        setRecordSeconds(recordSecondsRef.current);
      }, 1000);
    } catch {
      pushToast({
        type: 'error',
        title: 'Izin mikrofon ditolak',
        description: 'Izinkan akses mikrofon di browser untuk mengirim Voice Note (VN).',
      });
    }
  };

  const cancelRecording = () => {
    const mr = mediaRecorderRef.current;
    if (recordTimerRef.current) clearInterval(recordTimerRef.current);
    if (mr) {
      mr.onstop = null;
      mr.stream.getTracks().forEach((t) => t.stop());
      if (mr.state !== 'inactive') mr.stop();
    }
    mediaRecorderRef.current = null;
    audioChunksRef.current = [];
    setRecording(false);
    setRecordSeconds(0);
    sendTypingSignal(false);
  };

  const finishAndSendVoiceNote = () => {
    const mr = mediaRecorderRef.current;
    if (!mr || !selectedPeerId) return;
    const duration = Math.max(recordSecondsRef.current, 1);
    if (recordTimerRef.current) clearInterval(recordTimerRef.current);

    mr.onstop = async () => {
      mr.stream.getTracks().forEach((t) => t.stop());
      const blob = new Blob(audioChunksRef.current, { type: mr.mimeType || 'audio/webm' });
      setRecording(false);
      setRecordSeconds(0);
      sendTypingSignal(false);
      if (blob.size === 0) return;

      setSending(true);
      try {
        const b64 = await fileToBase64(blob);
        const created = await apiRequest<ChatMessage>('/api/chat/messages', {
          method: 'POST',
          body: {
            recipient_id: selectedPeerId,
            message_type: 'voice',
            content: '',
            file_name: `voice-note-${Date.now()}.webm`,
            mime_type: blob.type || 'audio/webm',
            file_data_base64: b64,
            duration_sec: duration,
          },
        });
        setMessages((prev) => (prev.some((m) => m.id === created.id) ? prev : [...prev, created]));
        setTimeout(() => messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' }), 40);
        void loadContacts();
      } catch (err) {
        pushToast({
          type: 'error',
          title: 'Gagal mengirim Voice Note',
          description: err instanceof ApiError ? err.message : '',
        });
      } finally {
        setSending(false);
      }
    };

    if (mr.state !== 'inactive') mr.stop();
  };

  const handleReact = async (messageId: string, emoji: string) => {
    setReactPickerMsgId(null);
    try {
      const updated = await apiRequest<ChatMessage>(`/api/chat/messages/${messageId}/react`, {
        method: 'POST',
        body: { emoji },
      });
      setMessages((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
    } catch {
      // ignore
    }
  };

  const onlineContactsCount = enrichedContacts.filter((c) => c.is_online).length;
  const unreadContactsCount = enrichedContacts.filter((c) => c.unread_count > 0).length;
  const visibleContacts = useMemo(() => {
    if (contactFilter === 'online') return enrichedContacts.filter((c) => c.is_online);
    if (contactFilter === 'unread') return enrichedContacts.filter((c) => c.unread_count > 0);
    return enrichedContacts;
  }, [enrichedContacts, contactFilter]);

  const waWallpaperStyle: React.CSSProperties = {
    backgroundColor: '#EFEAE2',
    backgroundImage: `url("data:image/svg+xml,%3Csvg width='80' height='80' viewBox='0 0 80 80' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='none' stroke='%23D6CEC2' stroke-width='1' opacity='0.45'%3E%3Ccircle cx='16' cy='16' r='5'/%3E%3Cpath d='M48 12l8 4-4 8-8-4z'/%3E%3Cpath d='M12 52h12v8H12z'/%3E%3Ccircle cx='60' cy='58' r='6'/%3E%3Cpath d='M36 36l6 6m0-6l-6 6'/%3E%3C/g%3E%3C/svg%3E")`,
  };

  return (
    <div className="space-y-3">
      {/* Main WhatsApp Web Pro 2-Pane Container */}
      <div className="flex h-[calc(100vh-135px)] min-h-[560px] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-lg">
        {/* LEFT PANE: WhatsApp Web Contacts Sidebar */}
        <div
          className={`flex w-full flex-col border-r border-slate-200 bg-white md:w-[340px] lg:w-[380px] ${
            selectedPeerId ? 'hidden md:flex' : 'flex'
          }`}
        >
          {/* WA Left Header */}
          <div className="flex items-center justify-between bg-[#F0F2F5] px-4 py-3 border-b border-slate-200/80">
            <div className="flex items-center gap-2.5 min-w-0">
              <UserAvatar
                name={user?.full_name ?? 'Saya'}
                avatarUrl={user?.avatar_url}
                size="sm"
                isOnline
                showPresence
              />
              <div className="min-w-0">
                <p className="truncate text-sm font-extrabold text-slate-900">Chat Internal</p>
                <p className="text-[11px] font-medium text-[#008069]">
                  {onlineContactsCount} rekan sedang online
                </p>
              </div>
            </div>
            <span className="rounded-full bg-[#00A884]/15 px-2.5 py-0.5 text-[10px] font-extrabold text-[#008069]">
              REALTIME
            </span>
          </div>

          {/* Search & Quick Filter Pills */}
          <div className="space-y-2 border-b border-slate-100 bg-white px-3 py-2.5">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
              <input
                type="search"
                value={contactSearch}
                onChange={(e) => setContactSearch(e.target.value)}
                placeholder="Cari nama staf, cabang, atau role..."
                className="w-full rounded-xl bg-[#F0F2F5] py-2 pl-9 pr-3 text-xs text-slate-800 outline-none placeholder:text-slate-400 focus:bg-white focus:ring-2 focus:ring-[#00A884]/30"
              />
            </div>
            <div className="flex items-center gap-1.5">
              {[
                { id: 'all' as const, label: `Semua (${enrichedContacts.length})` },
                { id: 'online' as const, label: `Online (${onlineContactsCount})` },
                { id: 'unread' as const, label: `Belum Dibaca (${unreadContactsCount})` },
              ].map((pill) => (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setContactFilter(pill.id)}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-bold transition ${
                    contactFilter === pill.id
                      ? 'bg-[#D9FDD3] text-[#008069]'
                      : 'bg-[#F0F2F5] text-slate-600 hover:bg-slate-200/70'
                  }`}
                >
                  {pill.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 divide-y divide-slate-100 overflow-y-auto">
            {visibleContacts.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-400">
                Tidak ada kontak yang sesuai filter.
              </div>
            ) : (
              visibleContacts.map((c) => {
                const isSelected = c.user_id === selectedPeerId;
                const isTyping = Boolean(typingFromUsers[c.user_id]);
                const last = c.last_message;
                const lastPreview = isTyping
                  ? 'sedang mengetik...'
                  : !last
                    ? c.bio || 'Mulai percakapan internal'
                    : last.message_type === 'voice'
                      ? 'Pesan suara (Voice Note)'
                      : last.message_type === 'image'
                        ? 'Foto lampiran'
                        : last.message_type === 'file'
                          ? `Dokumen: ${last.attachment?.file_name || 'File'}`
                          : last.content;

                return (
                  <button
                    key={c.user_id}
                    type="button"
                    onClick={() => setSelectedPeerId(c.user_id)}
                    className={`flex w-full items-center gap-3 px-3.5 py-3 text-left transition ${
                      isSelected ? 'bg-[#F0F2F5]' : 'hover:bg-slate-50'
                    }`}
                  >
                    <UserAvatar
                      name={c.full_name}
                      avatarUrl={c.avatar_url}
                      size="md"
                      isOnline={c.is_online}
                      showPresence
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="truncate text-[13px] font-bold text-slate-900">{c.full_name}</p>
                        {last && (
                          <span
                            className={`shrink-0 font-mono text-[10px] ${
                              c.unread_count > 0 ? 'font-bold text-[#00A884]' : 'text-slate-400'
                            }`}
                          >
                            {formatMsgTime(last.created_at)}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5">
                        <span className="rounded bg-slate-100 px-1.5 py-0.2 text-[10px] font-semibold text-slate-600">
                          {c.roles.map((r) => ROLE_LABELS[r]).join(', ')}
                        </span>
                        <span
                          className={`text-[10px] font-semibold ${
                            c.is_online ? 'text-[#00A884]' : 'text-slate-400'
                          }`}
                        >
                          {c.is_online ? 'Online' : 'Offline'}
                        </span>
                      </div>
                      <div className="mt-1 flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1">
                          {last && last.sender_id === user?.user_id && !isTyping && (
                            <DeliveryTicks status={last.status} />
                          )}
                          <p
                            className={`truncate text-xs ${
                              isTyping
                                ? 'font-bold text-[#00A884]'
                                : c.unread_count > 0
                                  ? 'font-semibold text-slate-800'
                                  : 'text-slate-500'
                            }`}
                          >
                            {lastPreview}
                          </p>
                        </div>
                        {c.unread_count > 0 && (
                          <span className="flex h-5 min-w-[20px] shrink-0 items-center justify-center rounded-full bg-[#25D366] px-1.5 font-mono text-[10px] font-extrabold text-white">
                            {c.unread_count}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* RIGHT PANE: Active WhatsApp Conversation */}
        <div
          style={waWallpaperStyle}
          className={`flex min-w-0 flex-1 flex-col ${
            !selectedPeerId ? 'hidden md:flex' : 'flex'
          }`}
        >
          {!activePeer ? (
            <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
              <div className="flex h-20 w-20 items-center justify-center rounded-full bg-white shadow-md ring-1 ring-slate-200/80">
                <img
                  src="/jcf-logo.png"
                  alt="Jakarta Cheese Factory"
                  className="h-14 w-14 rounded-full object-cover"
                />
              </div>
              <h2 className="mt-5 text-lg font-extrabold text-slate-800">
                JCF Internal Messenger
              </h2>
              <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-slate-600">
                Pilih kontak staf Gudang Pusat atau PIC Cabang di sebelah kiri untuk koordinasi pesanan, pengiriman, foto produk, dokumen, dan Voice Note (VN) secara realtime.
              </p>
              <div className="mt-5 flex flex-wrap justify-center gap-2 text-[11px] font-semibold text-slate-600">
                <span className="inline-flex items-center gap-1 rounded-full bg-white/95 px-3 py-1.5 shadow-2xs">
                  <Check className="h-3.5 w-3.5 text-slate-400" /> Ceklis 1 · Offline
                </span>
                <span className="inline-flex items-center gap-1 rounded-full bg-white/95 px-3 py-1.5 shadow-2xs">
                  <CheckCheck className="h-3.5 w-3.5 text-slate-500" /> Ceklis 2 · Online
                </span>
                <span className="inline-flex items-center gap-1 rounded-full bg-white/95 px-3 py-1.5 shadow-2xs">
                  <CheckCheck className="h-3.5 w-3.5 text-[#53BDEB]" /> Ceklis 2 Biru · Dibaca
                </span>
              </div>
            </div>
          ) : (
            <>
              {/* WA Conversation Header */}
              <div className="flex items-center justify-between border-b border-slate-200/80 bg-[#F0F2F5] px-4 py-2.5">
                <div className="flex min-w-0 items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setSelectedPeerId(null)}
                    className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-200/70 md:hidden"
                    aria-label="Kembali ke daftar kontak"
                  >
                    <ArrowLeft className="h-5 w-5" />
                  </button>
                  <UserAvatar
                    name={activePeer.full_name}
                    avatarUrl={activePeer.avatar_url}
                    size="md"
                    isOnline={activePeer.is_online}
                    showPresence
                  />
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <p className="truncate text-sm font-extrabold text-slate-900">
                        {activePeer.full_name}
                      </p>
                      <span className="hidden rounded bg-white px-2 py-0.5 text-[10px] font-bold text-slate-700 ring-1 ring-slate-200 sm:inline">
                        {activePeer.roles.map((r) => ROLE_LABELS[r]).join(', ')}
                      </span>
                    </div>
                    <p
                      className={`truncate text-xs font-semibold ${
                        typingFromUsers[activePeer.user_id]
                          ? 'text-[#008069]'
                          : activePeer.is_online
                            ? 'text-[#008069]'
                            : 'text-slate-500'
                      }`}
                    >
                      {typingFromUsers[activePeer.user_id]
                        ? 'sedang mengetik...'
                        : formatPresenceLabel(activePeer.is_online, activePeer.last_seen_at)}
                    </p>
                  </div>
                </div>
                {activePeer.department && (
                  <span className="hidden rounded-lg bg-white/80 px-2.5 py-1 text-[11px] font-semibold text-slate-600 ring-1 ring-slate-200/80 lg:inline">
                    {activePeer.department}
                  </span>
                )}
              </div>

              {/* Message Thread */}
              <div className="flex-1 space-y-2.5 overflow-y-auto px-4 py-4">
                {msgPage < msgTotalPages && (
                  <div className="text-center">
                    <button
                      type="button"
                      disabled={loadingMsgs}
                      onClick={() => void loadMessages(activePeer.user_id, msgPage + 1, true)}
                      className="rounded-full border border-[#DDD4C4] bg-white px-3.5 py-1 text-[11px] font-semibold text-stone-600 shadow-xs hover:bg-stone-50"
                    >
                      {loadingMsgs ? 'Memuat...' : 'Muat pesan lebih lama'}
                    </button>
                  </div>
                )}

                {messages.length === 0 && !loadingMsgs ? (
                  <div className="py-12 text-center text-xs text-stone-500">
                    Belum ada pesan dengan {activePeer.full_name}. Kirim sapaan pertama! 👋
                  </div>
                ) : (
                  messages.map((m, idx) => {
                    const isMine = m.sender_id === user?.user_id;
                    const dateLabel = formatMsgDateLabel(m.created_at);
                    const prevDateLabel =
                      idx > 0 ? formatMsgDateLabel(messages[idx - 1].created_at) : null;
                    const showDateDivider = dateLabel !== prevDateLabel;

                    return (
                      <React.Fragment key={m.id}>
                        {showDateDivider && (
                          <div className="my-2 flex justify-center">
                            <span className="rounded-full border border-[#E2DACB] bg-white/90 px-3 py-0.5 text-[10px] font-bold text-stone-500 shadow-2xs">
                              {dateLabel}
                            </span>
                          </div>
                        )}
                        <div className={`group flex ${isMine ? 'justify-end' : 'justify-start'}`}>
                          <div className="relative max-w-[82%] sm:max-w-[70%]">
                            <div
                              className={`rounded-xl px-3 py-2 shadow-xs ${
                                isMine
                                  ? 'rounded-tr-none bg-[#D9FDD3] text-slate-900 shadow-emerald-950/5'
                                  : 'rounded-tl-none bg-white text-slate-900 shadow-slate-950/5'
                              }`}
                            >
                              {/* Image Attachment */}
                              {m.attachment && m.message_type === 'image' && (
                                <button
                                  type="button"
                                  onClick={() => setLightboxUrl(buildAuthedFileUrl(m.attachment!.url))}
                                  className="mb-1.5 block overflow-hidden rounded-xl border border-black/5"
                                >
                                  <img
                                    src={buildAuthedFileUrl(m.attachment.url)}
                                    alt={m.attachment.file_name}
                                    className="max-h-60 w-auto object-cover"
                                  />
                                </button>
                              )}

                              {/* Voice Note Attachment */}
                              {m.attachment && m.message_type === 'voice' && (
                                <VoiceNoteBubble
                                  url={m.attachment.url}
                                  durationSec={m.attachment.duration_sec}
                                  isMine={isMine}
                                />
                              )}

                              {/* Generic File Attachment */}
                              {m.attachment && m.message_type === 'file' && (
                                <a
                                  href={buildAuthedFileUrl(m.attachment.url, true)}
                                  download={m.attachment.file_name}
                                  className="mb-1.5 flex items-center gap-2.5 rounded-xl border border-black/10 bg-black/[0.03] px-3 py-2 transition hover:bg-black/[0.06]"
                                >
                                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-amber-100 text-amber-800">
                                    <FileText className="h-4 w-4" />
                                  </div>
                                  <div className="min-w-0 flex-1">
                                    <p className="truncate text-xs font-bold text-stone-900">
                                      {m.attachment.file_name}
                                    </p>
                                    <p className="font-mono text-[10px] text-stone-500">
                                      {formatFileSize(m.attachment.size_bytes)}
                                    </p>
                                  </div>
                                  <Download className="h-4 w-4 shrink-0 text-stone-600" />
                                </a>
                              )}

                              {/* Text Content */}
                              {m.content && (
                                <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed">
                                  {m.content}
                                </p>
                              )}

                              {/* Meta: Time + WhatsApp Ticks */}
                              <div className="mt-1 flex items-center justify-end gap-1">
                                <span className="font-mono text-[10px] text-stone-500">
                                  {formatMsgTime(m.created_at)}
                                </span>
                                {isMine && <DeliveryTicks status={m.status} />}
                              </div>
                            </div>

                            {/* Reactions Display */}
                            {m.reactions.length > 0 && (
                              <div
                                className={`mt-0.5 flex flex-wrap gap-1 ${
                                  isMine ? 'justify-end' : 'justify-start'
                                }`}
                              >
                                {m.reactions.map((r, rIdx) => (
                                  <button
                                    key={`${r.user_id}-${rIdx}`}
                                    type="button"
                                    onClick={() => void handleReact(m.id, r.emoji)}
                                    title={r.user_name}
                                    className="rounded-full border border-[#E2DACB] bg-white px-1.5 py-0.2 text-xs shadow-2xs hover:scale-110 transition"
                                  >
                                    {r.emoji}
                                  </button>
                                ))}
                              </div>
                            )}

                            {/* Quick Reaction Hover Trigger */}
                            <button
                              type="button"
                              onClick={() =>
                                setReactPickerMsgId(reactPickerMsgId === m.id ? null : m.id)
                              }
                              className={`absolute top-1 opacity-0 transition group-hover:opacity-100 rounded-full border border-[#E2DACB] bg-white p-1 text-stone-400 shadow-xs hover:text-stone-700 ${
                                isMine ? '-left-7' : '-right-7'
                              }`}
                              title="Beri reaksi emoticon"
                            >
                              <Smile className="h-3.5 w-3.5" />
                            </button>

                            {reactPickerMsgId === m.id && (
                              <div
                                className={`absolute -top-9 z-20 flex items-center gap-1 rounded-full border border-[#E2DACB] bg-white px-2 py-1 shadow-md ${
                                  isMine ? 'right-0' : 'left-0'
                                }`}
                              >
                                {QUICK_REACTIONS.map((em) => (
                                  <button
                                    key={em}
                                    type="button"
                                    onClick={() => void handleReact(m.id, em)}
                                    className="text-base transition hover:scale-125"
                                  >
                                    {em}
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                      </React.Fragment>
                    );
                  })
                )}

                {/* Live Typing Bubble */}
                {typingFromUsers[activePeer.user_id] && (
                  <div className="flex justify-start">
                    <div className="inline-flex items-center gap-2 rounded-2xl rounded-tl-sm border border-[#E8E2D6] bg-white px-3.5 py-2 text-xs font-medium text-emerald-700 shadow-xs">
                      <span>{activePeer.full_name.split(' ')[0]} sedang mengetik</span>
                      <span className="inline-flex gap-0.5">
                        <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-emerald-500" />
                        <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-emerald-500 [animation-delay:120ms]" />
                        <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-emerald-500 [animation-delay:240ms]" />
                      </span>
                    </div>
                  </div>
                )}

                <div ref={messagesEndRef} />
              </div>

              {/* Pending File Preview */}
              {pendingFile && (
                <div className="flex items-center justify-between gap-3 border-t border-[#E5DEC9] bg-amber-50/70 px-4 py-2">
                  <div className="flex min-w-0 items-center gap-2.5">
                    {pendingFile.previewUrl ? (
                      <img
                        src={pendingFile.previewUrl}
                        alt="preview"
                        className="h-10 w-10 rounded-lg object-cover border border-amber-200"
                      />
                    ) : (
                      <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-amber-100 text-amber-800">
                        <FileText className="h-5 w-5" />
                      </div>
                    )}
                    <div className="min-w-0">
                      <p className="truncate text-xs font-bold text-stone-900">
                        {pendingFile.file.name}
                      </p>
                      <p className="font-mono text-[10px] text-stone-500">
                        {formatFileSize(pendingFile.file.size)} · Siap dikirim
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      if (pendingFile.previewUrl) URL.revokeObjectURL(pendingFile.previewUrl);
                      setPendingFile(null);
                    }}
                    className="rounded-lg p-1 text-stone-500 hover:bg-stone-200/60"
                    aria-label="Hapus lampiran"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              )}

              {/* Emoji Picker Popover */}
              {emojiOpen && (
                <div className="border-t border-[#E5DEC9] bg-white p-3">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-stone-500">
                      Pilih Emoticon
                    </span>
                    <button
                      type="button"
                      onClick={() => setEmojiOpen(false)}
                      className="text-stone-400 hover:text-stone-700"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                  <div className="max-h-44 space-y-2.5 overflow-y-auto">
                    {EMOJI_CATEGORIES.map((cat) => (
                      <div key={cat.label}>
                        <p className="mb-1 text-[10px] font-bold text-stone-400">{cat.label}</p>
                        <div className="flex flex-wrap gap-1">
                          {cat.items.map((em) => (
                            <button
                              key={em}
                              type="button"
                              onClick={() => handleTextChange(text + em)}
                              className="rounded-lg p-1.5 text-lg transition hover:bg-amber-50 hover:scale-110"
                            >
                              {em}
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* WhatsApp Web Composer Bar */}
              <div className="border-t border-slate-200/80 bg-[#F0F2F5] px-3.5 py-2.5">
                {recording ? (
                  <div className="flex items-center justify-between gap-3 rounded-full border border-rose-200 bg-white px-4 py-2 shadow-xs">
                    <div className="flex items-center gap-2.5">
                      <span className="h-3 w-3 animate-pulse rounded-full bg-rose-600" />
                      <span className="text-xs font-bold text-rose-900">
                        Merekam Voice Note...
                      </span>
                      <span className="font-mono text-xs font-bold text-rose-700 tabular-nums">
                        {formatDuration(recordSeconds)}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={cancelRecording}
                        className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-bold text-rose-700 hover:bg-rose-100"
                      >
                        <Trash2 className="h-3.5 w-3.5" /> Batal
                      </button>
                      <button
                        type="button"
                        onClick={finishAndSendVoiceNote}
                        className="inline-flex items-center gap-1 rounded-full bg-[#00A884] px-3.5 py-1.5 text-xs font-bold text-white hover:bg-[#008069]"
                      >
                        <Square className="h-3 w-3 fill-current" /> Kirim VN
                      </button>
                    </div>
                  </div>
                ) : (
                  <form onSubmit={handleSend} className="flex items-end gap-2">
                    <input
                      ref={fileInputRef}
                      type="file"
                      onChange={handlePickFile}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => setEmojiOpen((o) => !o)}
                      className={`rounded-full p-2.5 transition ${
                        emojiOpen
                          ? 'bg-[#D9FDD3] text-[#008069]'
                          : 'text-slate-500 hover:bg-slate-200/70 hover:text-slate-800'
                      }`}
                      title="Sisipkan Emoticon"
                    >
                      <Smile className="h-5 w-5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="rounded-full p-2.5 text-slate-500 transition hover:bg-slate-200/70 hover:text-slate-800"
                      title="Kirim File / Foto (maks 10MB)"
                    >
                      <Paperclip className="h-5 w-5" />
                    </button>

                    <textarea
                      rows={1}
                      value={text}
                      onChange={(e) => handleTextChange(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          void handleSend();
                        }
                      }}
                      placeholder={
                        pendingFile
                          ? 'Tambahkan keterangan lampiran...'
                          : `Ketik pesan untuk ${activePeer.full_name.split(' ')[0]}...`
                      }
                      className="max-h-28 min-h-[42px] flex-1 resize-none rounded-2xl border border-transparent bg-white px-4 py-2.5 text-sm text-slate-900 shadow-2xs outline-none focus:border-[#00A884]/40"
                    />

                    {text.trim() || pendingFile ? (
                      <button
                        type="submit"
                        disabled={sending}
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#00A884] text-white shadow-sm transition hover:bg-[#008069] disabled:opacity-50"
                        title="Kirim pesan"
                      >
                        <Send className="h-4 w-4" />
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={sending}
                        onClick={() => void startRecording()}
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#00A884] text-white shadow-sm transition hover:bg-[#008069]"
                        title="Rekam Voice Note (VN)"
                      >
                        <Mic className="h-4 w-4" />
                      </button>
                    )}
                  </form>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Image Lightbox Modal */}
      <Modal
        open={Boolean(lightboxUrl)}
        onClose={() => setLightboxUrl(null)}
        title="Preview Lampiran Gambar"
        maxWidth="max-w-3xl"
      >
        {lightboxUrl && (
          <div className="space-y-3 text-center">
            <img
              src={lightboxUrl}
              alt="Lampiran"
              className="mx-auto max-h-[68vh] rounded-xl object-contain"
            />
            <div className="flex justify-center">
              <a
                href={`${lightboxUrl}&download=1`}
                download
                className="inline-flex items-center gap-1.5 rounded-xl bg-stone-900 px-4 py-2 text-xs font-bold text-amber-50 hover:bg-stone-800"
              >
                <ImageIcon className="h-4 w-4" /> Unduh Gambar Asli
              </a>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
