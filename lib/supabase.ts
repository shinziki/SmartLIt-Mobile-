import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient } from '@supabase/supabase-js';
import { AppState } from 'react-native';
import 'react-native-url-polyfill/auto';

// Retrieve your environment variables safely
const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL!;
const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY!;

/**
 * React Native's fetch has no timeout. A request started while the connection drops
 * (e.g. the background token refresh) can then hang forever, and every later auth call
 * waits behind it, leaving screens on "Loading…" even after the internet comes back.
 */
const REQUEST_TIMEOUT_MS = 15_000;
/**
 * Reads get a shorter first try and one retry: on some mobile networks a request now and
 * then stalls while connecting (and would sit there until the timeout), while the same
 * request sent again goes straight through. Writes are never repeated automatically
 * (the first one may have reached the server), so they keep the single longer timeout.
 */
const READ_FIRST_TRY_MS = 10_000;
const READ_RETRY_MS = 20_000;

/** A request that ran out of time (instead of the browser-style "AbortError: Aborted"). */
class RequestTimeoutError extends Error {
  constructor() {
    super('The connection is slow: the server took too long to answer. Pull down or try again.');
    this.name = 'TimeoutError';
  }
}

function methodOf(input: RequestInfo | URL, init?: RequestInit): string {
  return (init?.method ?? (typeof input === 'object' && 'method' in input ? (input as Request).method : 'GET')).toUpperCase();
}

/** One attempt with its own time limit; the caller's own abort still cancels it. */
async function attempt(input: RequestInfo | URL, init: RequestInit | undefined, ms: number): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, ms);
  const onCallerAbort = () => controller.abort();
  init?.signal?.addEventListener?.('abort', onCallerAbort);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } catch (err) {
    if (timedOut && !init?.signal?.aborted) throw new RequestTimeoutError();
    throw err;
  } finally {
    clearTimeout(timer);
    init?.signal?.removeEventListener?.('abort', onCallerAbort);
  }
}

/**
 * Sign-in and login renewal (/auth/v1/token). Renewing swaps the saved login for a new
 * one on the server; cutting the request off after the server did the swap would leave
 * the phone with the old, now-used login, and the next renewal would sign the athlete
 * out ("not recognised" after being logged in before). These get plenty of time.
 */
const AUTH_TOKEN_TIMEOUT_MS = 60_000;

function urlOf(input: RequestInfo | URL): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url;
}

const fetchWithTimeout: typeof fetch = async (input, init) => {
  if (urlOf(input).includes('/auth/v1/token')) return attempt(input, init, AUTH_TOKEN_TIMEOUT_MS);
  const method = methodOf(input, init);
  if (method !== 'GET' && method !== 'HEAD') return attempt(input, init, REQUEST_TIMEOUT_MS);
  try {
    return await attempt(input, init, READ_FIRST_TRY_MS);
  } catch (err) {
    // Cancelled by the caller: don't retry. Timed out or the connection failed: once more.
    if (init?.signal?.aborted) throw err;
    if (__DEV__) console.log('[supabase] read stalled, retrying once:', (err as Error)?.message);
    return attempt(input, init, READ_RETRY_MS);
  }
};

// Initialize and export the client instance
export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
        storage: AsyncStorage as any, // Persists user sessions on the mobile device
        autoRefreshToken: true,        // Automatically refreshes expired auth tokens
        persistSession: true,
        detectSessionInUrl: false,     // Required false: Mobile apps lack a standard web URL bar
    },
    global: { fetch: fetchWithTimeout },
});

// Supabase's guidance for React Native: refresh tokens only while the app is in the
// foreground, and resume refreshing as soon as it returns.
AppState.addEventListener('change', (state) => {
    if (state === 'active') {
        supabase.auth.startAutoRefresh();
    } else {
        supabase.auth.stopAutoRefresh();
    }
});
