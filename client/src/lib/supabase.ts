/// <reference types="vite/client" />
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const SUPABASE_URL = (import.meta.env?.VITE_SUPABASE_URL as string | undefined)?.trim() || '';
const SUPABASE_ANON_KEY = (import.meta.env?.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim() || '';

let cachedClient: SupabaseClient | null = null;

export function isSupabaseConfigured(): boolean {
  return Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
}

export function getSupabaseClient(): SupabaseClient | null {
  if (!isSupabaseConfigured()) return null;
  if (!cachedClient) {
    cachedClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
  }
  return cachedClient;
}

/**
 * Signs in via Supabase Auth using either Email OR Username.
 * When a username (without '@') is entered, resolves the email through the
 * SECURITY DEFINER RPC `resolve_login_email` created in migration 0008.
 */
export async function signInWithSupabase(
  identifier: string,
  password: string
): Promise<{ accessToken: string; email: string }> {
  const client = getSupabaseClient();
  if (!client) {
    throw new Error('Supabase belum dikonfigurasi pada environment');
  }

  let emailToUse = identifier.trim().toLowerCase();
  if (!emailToUse.includes('@')) {
    const { data, error: rpcErr } = await client.rpc('resolve_login_email', {
      p_identifier: emailToUse,
    });
    if (rpcErr || !data || typeof data !== 'string') {
      throw new Error('Email / username atau kata sandi tidak valid');
    }
    emailToUse = data;
  }

  const { data, error } = await client.auth.signInWithPassword({
    email: emailToUse,
    password,
  });

  if (error || !data.session?.access_token) {
    throw new Error('Email / username atau kata sandi tidak valid');
  }

  return {
    accessToken: data.session.access_token,
    email: data.user?.email || emailToUse,
  };
}

export async function signOutSupabase(): Promise<void> {
  const client = getSupabaseClient();
  if (!client) return;
  try {
    await client.auth.signOut();
  } catch {
    // ignore signout error when offline
  }
}
