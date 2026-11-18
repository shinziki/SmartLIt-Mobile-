import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';

import { getSavedCoachEmail } from './coachSession';
import { toEmailHash } from './privacy';
import { getCurrentAthleteRecord } from './sessionService';
import { supabase } from './supabase';

/**
 * Privacy & data consent (RA 10173). Shown once to every athlete (after sign-in, before
 * watch pairing) and every coach (after sign-in, before the coach screens), and again
 * whenever the notice changes (bump CONSENT_VERSION).
 *
 * The answer is kept on the phone (so it works offline) and recorded in
 * tbl_privacy_consents (supabase_privacy_consent.sql); an answer given offline is uploaded
 * the next time the app checks.
 */

/** Change this when the consent text in components/PrivacyConsentScreen.tsx changes. */
export const CONSENT_VERSION = '2026-11-v1';

const LOCAL_KEY = '@smartathlete_privacy_consent_v1:';

export type ConsentRole = 'athlete' | 'coach';

interface LocalConsent {
  version: string;
  role?: ConsentRole;
  acceptedAt: string;
  adultOrGuardian: boolean;
  uploaded: boolean;
}

const consentListeners = new Set<() => void>();

async function readLocal(userId: string): Promise<LocalConsent | null> {
  try {
    const raw = await AsyncStorage.getItem(LOCAL_KEY + userId);
    return raw ? (JSON.parse(raw) as LocalConsent) : null;
  } catch {
    return null;
  }
}

const isAuthUserId = (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

async function upload(userId: string, c: LocalConsent): Promise<boolean> {
  if (!isAuthUserId(userId)) return false;
  try {
    const role: ConsentRole = c.role ?? 'athlete';
    const athlete = role === 'athlete' ? await getCurrentAthleteRecord() : null;
    const row: Record<string, unknown> = {
      user_id: userId,
      athlete_id: athlete?.id ?? null,
      version: c.version,
      adult_or_guardian: c.adultOrGuardian,
      accepted_at: c.acceptedAt,
      platform: Platform.OS,
      role,
    };
    const save = () =>
      supabase
        .from('tbl_privacy_consents')
        .upsert(row, { onConflict: 'user_id,version', ignoreDuplicates: true });
    let { error } = await save();
    // The role column comes with the updated supabase_privacy_consent.sql; save without it until then
    if (error && /role|PGRST204|42703/.test(`${error.code} ${error.message}`)) {
      delete row.role;
      ({ error } = await save());
    }
    // Table not created yet (SQL not run): keep the answer on the phone and move on
    if (error && /tbl_privacy_consents|42P01|PGRST205/.test(`${error.code} ${error.message}`)) return false;
    return !error;
  } catch {
    return false;
  }
}

/** Whether this user agreed to the current notice (this phone, or recorded earlier). */
export async function hasConsented(userId: string): Promise<boolean> {
  const local = await readLocal(userId);
  if (local?.version === CONSENT_VERSION) {
    if (!local.uploaded && (await upload(userId, local))) {
      await AsyncStorage.setItem(LOCAL_KEY + userId, JSON.stringify({ ...local, uploaded: true })).catch(
        () => undefined
      );
    }
    return true;
  }
  // Agreed on another phone?
  if (!isAuthUserId(userId)) return false;
  try {
    const { data, error } = await supabase
      .from('tbl_privacy_consents')
      .select('accepted_at, adult_or_guardian')
      .eq('user_id', userId)
      .eq('version', CONSENT_VERSION)
      .maybeSingle();
    if (!error && data) {
      const c: LocalConsent = {
        version: CONSENT_VERSION,
        acceptedAt: data.accepted_at,
        adultOrGuardian: !!data.adult_or_guardian,
        uploaded: true,
      };
      await AsyncStorage.setItem(LOCAL_KEY + userId, JSON.stringify(c)).catch(() => undefined);
      return true;
    }
  } catch {}
  return false;
}

/** The user tapped "I agree". */
export async function recordConsent(
  userId: string,
  adultOrGuardian: boolean,
  role: ConsentRole = 'athlete'
): Promise<void> {
  const c: LocalConsent = {
    version: CONSENT_VERSION,
    role,
    acceptedAt: new Date().toISOString(),
    adultOrGuardian,
    uploaded: false,
  };
  c.uploaded = await upload(userId, c);
  await AsyncStorage.setItem(LOCAL_KEY + userId, JSON.stringify(c));
  consentListeners.forEach((l) => l());
}

/** Runs `fn` once this user has agreed (right away if they already have). */
export function whenConsented(userId: string, fn: () => void): () => void {
  let done = false;
  const run = () => {
    if (done) return;
    done = true;
    consentListeners.delete(run);
    fn();
  };
  consentListeners.add(run);
  hasConsented(userId)
    .then((ok) => ok && run())
    .catch(() => undefined);
  return () => {
    done = true;
    consentListeners.delete(run);
  };
}

/**
 * The id consent is kept under. Athletes always have a Supabase login; a coach may be
 * signed in without one (older accounts), so the saved coach login is used then. Only
 * answers given with a Supabase login are uploaded (the table is keyed by auth user).
 */
export async function consentUserId(role: ConsentRole): Promise<string | null> {
  try {
    const { data } = await supabase.auth.getSession();
    const id = data.session?.user?.id;
    if (id) return id;
  } catch {}
  if (role !== 'coach') return null;
  const saved = await getSavedCoachEmail();
  return saved ? `coach:${toEmailHash(saved)}` : null;
}

/** Where a signed-in coach goes first: the privacy notice until they agree, then Home. */
export async function coachEntryRoute(): Promise<string> {
  const id = await consentUserId('coach');
  if (id && !(await hasConsented(id))) return '/coach/privacy-consent';
  return '/coach/home';
}
