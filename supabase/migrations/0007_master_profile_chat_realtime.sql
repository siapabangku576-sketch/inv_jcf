-- Migration 0007: Master Role, User Profile Fields, Direct Master Edit Tracking, and WhatsApp-Style Internal Chat + Realtime

-- 1. Add 'master' role to app_role enum if not already present
do $$
begin
  if not exists (
    select 1 from pg_enum e
    join pg_type t on t.oid = e.enumtypid
    where t.typname = 'app_role' and e.enumlabel = 'master'
  ) then
    alter type public.app_role add value 'master' before 'admin';
  end if;
end $$;

-- 2. Extend profiles with self-profile and online presence metadata
alter table public.profiles
  add column if not exists phone text,
  add column if not exists department text,
  add column if not exists bio text,
  add column if not exists avatar_url text,
  add column if not exists last_seen_at timestamptz;

-- 3. Track updated_by on core operational tables for Master direct-edit attribution
alter table public.orders
  add column if not exists updated_by uuid references auth.users(id);

alter table public.production_batches
  add column if not exists updated_at timestamptz default now(),
  add column if not exists updated_by uuid references auth.users(id);

alter table public.shipments
  add column if not exists updated_at timestamptz default now(),
  add column if not exists updated_by uuid references auth.users(id);

-- 4. WhatsApp-style internal chat tables
create table if not exists public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid not null references auth.users(id),
  recipient_id uuid not null references auth.users(id),
  message_type text not null check (message_type in ('text', 'image', 'file', 'voice')) default 'text',
  content text not null default '',
  attachment_url text,
  attachment_name text,
  attachment_mime text,
  attachment_size_bytes bigint,
  voice_duration_sec integer,
  status text not null check (status in ('sent', 'delivered', 'read')) default 'sent',
  delivered_at timestamptz,
  read_at timestamptz,
  created_at timestamptz not null default now(),
  constraint chat_no_self_message check (sender_id <> recipient_id)
);

create index if not exists idx_chat_messages_pair_time
  on public.chat_messages (least(sender_id, recipient_id), greatest(sender_id, recipient_id), created_at desc);

create index if not exists idx_chat_messages_recipient_status
  on public.chat_messages (recipient_id, status);

create table if not exists public.chat_reactions (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references public.chat_messages(id) on delete cascade,
  user_id uuid not null references auth.users(id),
  emoji text not null,
  created_at timestamptz not null default now(),
  unique (message_id, user_id)
);

-- 5. RLS for chat tables (participants only)
alter table public.chat_messages enable row level security;
alter table public.chat_reactions enable row level security;

drop policy if exists chat_messages_participants_select on public.chat_messages;
create policy chat_messages_participants_select on public.chat_messages
  for select using (auth.uid() = sender_id or auth.uid() = recipient_id);

drop policy if exists chat_messages_sender_insert on public.chat_messages;
create policy chat_messages_sender_insert on public.chat_messages
  for insert with check (auth.uid() = sender_id);

drop policy if exists chat_messages_recipient_update on public.chat_messages;
create policy chat_messages_recipient_update on public.chat_messages
  for update using (auth.uid() = recipient_id);

drop policy if exists chat_reactions_participants on public.chat_reactions;
create policy chat_reactions_participants on public.chat_reactions
  for all using (
    exists (
      select 1 from public.chat_messages m
      where m.id = chat_reactions.message_id
        and (m.sender_id = auth.uid() or m.recipient_id = auth.uid())
    )
  );
