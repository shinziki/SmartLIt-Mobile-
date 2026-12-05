import AsyncStorage from '@react-native-async-storage/async-storage';

import { getAthleteRealNames, realNameOr } from './athleteNames';
import { supabase } from '@/lib/supabase';
import * as ImagePicker from 'expo-image-picker';

import { checkSingleFace } from '@/lib/faceMatch';
import { emailHash, maskFullName } from '@/lib/privacy';
import { getSavedCoachEmail } from './coachSession';

const BUCKET = 'avatars';

function publicUrl(path: string, version: string): string {
  const { data } = supabase.storage.from(BUCKET).getPublicUrl(path);
  return `${data.publicUrl}?v=${encodeURIComponent(version)}`;
}

const PHOTO_URL_KEY = '@smartathlete_photo_url_v1:';

/**
 * Returns the public URL of the user's profile photo, or null if none is set. The last
 * known URL is kept on the phone, so a slow or failed lookup still shows the photo.
 */
export async function getProfilePhotoUrl(userId: string): Promise<string | null> {
  try {
    const { data, error } = await supabase
      .from('tbl_profile_photos')
      .select('storage_path, updated_at')
      .eq('user_id', userId)
      .maybeSingle();
    if (error) throw error;
    const url = data ? publicUrl(data.storage_path, data.updated_at) : null;
    if (url) await AsyncStorage.setItem(PHOTO_URL_KEY + userId, url).catch(() => undefined);
    else await AsyncStorage.removeItem(PHOTO_URL_KEY + userId).catch(() => undefined);
    return url;
  } catch {
    // Couldn't check: show the photo we had
    return AsyncStorage.getItem(PHOTO_URL_KEY + userId).catch(() => null);
  }
}

const COACH_PHOTO_KEY = PHOTO_URL_KEY + 'coach';

/**
 * The signed-in coach's photo. Uses the Auth login when there is one; otherwise (sign-in
 * to Supabase Auth failed, e.g. an out-of-sync password) looks it up by the coach's saved email
 * (profile_photo_for_email_hash, supabase_coach_photo.sql). Falls back to the last known URL.
 */
export async function getCoachPhotoUrl(): Promise<string | null> {
  let email: string | null = null;
  try {
    const { data } = await supabase.auth.getSession();
    const user = data.session?.user;
    if (user?.id) {
      const url = await getProfilePhotoUrl(user.id);
      if (url) {
        await AsyncStorage.setItem(COACH_PHOTO_KEY, url).catch(() => undefined);
        return url;
      }
    }
    email = user?.email ?? (await getSavedCoachEmail());
  } catch {}
  if (!email) return getCachedCoachPhotoUrl();
  try {
    const hash = /^[0-9a-f]{64}$/.test(email.trim()) ? email.trim() : emailHash(email);
    const { data, error } = await supabase.rpc('profile_photo_for_email_hash', { p_email_hash: hash });
    if (error) throw error;
    const row = Array.isArray(data) ? data[0] : data;
    const url = row?.storage_path ? publicUrl(row.storage_path, row.updated_at) : null;
    if (url) await AsyncStorage.setItem(COACH_PHOTO_KEY, url).catch(() => undefined);
    else await AsyncStorage.removeItem(COACH_PHOTO_KEY).catch(() => undefined);
    return url;
  } catch (err: any) {
    console.warn('[profilePhoto] Coach photo lookup failed:', err?.message ?? err);
    return getCachedCoachPhotoUrl();
  }
}

/** The coach photo remembered on this phone (instant, offline), or null. */
export async function getCachedCoachPhotoUrl(): Promise<string | null> {
  return AsyncStorage.getItem(COACH_PHOTO_KEY).catch(() => null);
}

/** The photo URL remembered on this phone (instant, offline), or null. */
export async function getCachedProfilePhotoUrl(userId: string): Promise<string | null> {
  return AsyncStorage.getItem(PHOTO_URL_KEY + userId).catch(() => null);
}

/** Profile photo URLs for several users at once (coach roster), keyed by user id. */
export async function getProfilePhotoUrls(userIds: string[]): Promise<Map<string, string>> {
  const ids = Array.from(new Set(userIds.filter(Boolean)));
  if (ids.length === 0) return new Map();
  const { data, error } = await supabase
    .from('tbl_profile_photos')
    .select('user_id, storage_path, updated_at')
    .in('user_id', ids);
  if (error || !data) return new Map();
  return new Map(data.map((r: any) => [String(r.user_id), publicUrl(r.storage_path, r.updated_at)]));
}

const ATHLETE_PHOTOS_KEY = '@smartathlete_athlete_photos_v1';

/**
 * Every athlete's profile photo URL, keyed by athlete id (coach's athlete list). Needs
 * supabase_athlete_photos.sql: photos are stored per login, which the athlete list doesn't
 * know. The last list is kept on the phone, so a slow or failed lookup still shows photos.
 */
export async function getAthletePhotoUrls(): Promise<Map<number, string>> {
  try {
    const { data, error } = await supabase.rpc('sa_athlete_photos');
    if (error) throw error;
    const entries: [number, string][] = (Array.isArray(data) ? data : []).map((r: any) => [
      Number(r.athlete_id),
      publicUrl(r.storage_path, r.updated_at),
    ]);
    await AsyncStorage.setItem(ATHLETE_PHOTOS_KEY, JSON.stringify(entries)).catch(() => undefined);
    return new Map(entries);
  } catch (err: any) {
    if (/sa_athlete_photos/.test(err?.message ?? '')) {
      console.warn('[profilePhoto] Run supabase_athlete_photos.sql to show athlete photos to coaches');
    }
    try {
      const raw = await AsyncStorage.getItem(ATHLETE_PHOTOS_KEY);
      return new Map(raw ? (JSON.parse(raw) as [number, string][]) : []);
    } catch {
      return new Map();
    }
  }
}

/** Profile picture state for face checks (athletes). */
export interface PhotoLockStatus {
  /** Used for a face check: only the coach can change it now */
  locked: boolean;
  /** A change is waiting for the coach */
  pendingRequest: boolean;
}

export async function getPhotoLockStatus(userId: string): Promise<PhotoLockStatus> {
  const [photo, req] = await Promise.all([
    supabase.from('tbl_profile_photos').select('locked_at').eq('user_id', userId).maybeSingle(),
    supabase
      .from('tbl_profile_photo_requests')
      .select('id')
      .eq('user_id', userId)
      .eq('status', 'pending')
      .limit(1),
  ]);
  return {
    // Before supabase_face_verification.sql runs the column doesn't exist: not locked
    locked: !photo.error && !!(photo.data as any)?.locked_at,
    pendingRequest: !req.error && (req.data?.length ?? 0) > 0,
  };
}

/** Lets the user pick a square photo. Null if cancelled. */
async function pickSquarePhoto(): Promise<ImagePicker.ImagePickerAsset | null> {
  const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!permission.granted) {
    throw new Error('Allow photo access in your phone settings to choose a profile photo.');
  }
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsEditing: true,
    aspect: [1, 1],
    quality: 0.6,
  });
  if (result.canceled || !result.assets?.[0]) return null;
  return result.assets[0];
}

/** Face checks compare with this picture: it must show exactly one clear face. */
async function requireOneFace(uri: string): Promise<void> {
  const faces = await checkSingleFace(uri);
  if (faces === 'none') {
    throw new Error('No face found. Use a clear, front-facing photo of your face: it is used to verify it’s you.');
  }
  if (faces === 'many') {
    throw new Error('More than one face found. Use a photo of only you: it is used to verify it’s you.');
  }
}

async function uploadPhoto(path: string, asset: ImagePicker.ImagePickerAsset): Promise<void> {
  const ext = (asset.uri.split('.').pop() || 'jpg').toLowerCase().split('?')[0];
  const contentType = asset.mimeType || (ext === 'png' ? 'image/png' : 'image/jpeg');
  const body = await (await fetch(asset.uri)).arrayBuffer();
  const { error } = await supabase.storage.from(BUCKET).upload(path, body, { contentType, upsert: false });
  if (error) throw error;
}

/**
 * Lets the user pick (and crop) a photo from the library, uploads it to the
 * `avatars` bucket and records its location in tbl_profile_photos.
 * With `requireSingleFace` (athletes) the photo must show exactly one face.
 * Returns the new URL, null if cancelled, or throws on failure.
 */
export async function pickAndUploadProfilePhoto(
  userId: string,
  opts: { requireSingleFace?: boolean } = {}
): Promise<string | null> {
  const asset = await pickSquarePhoto();
  if (!asset) return null;
  if (opts.requireSingleFace) await requireOneFace(asset.uri);

  const { data: existing } = await supabase
    .from('tbl_profile_photos')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle();
  if ((existing as any)?.locked_at) {
    throw new Error('Your profile picture is locked for face checks. Request a change from your coach.');
  }

  // A new file name every time: a locked picture's file is never overwritten
  const ext = (asset.uri.split('.').pop() || 'jpg').toLowerCase().split('?')[0] === 'png' ? 'png' : 'jpg';
  const path = `${userId}/avatar-${Date.now()}.${ext}`;
  await uploadPhoto(path, asset);

  const updatedAt = new Date().toISOString();
  const { error: dbError } = await supabase
    .from('tbl_profile_photos')
    .upsert({ user_id: userId, storage_path: path, updated_at: updatedAt });
  if (dbError) {
    await supabase.storage.from(BUCKET).remove([path]);
    throw dbError;
  }
  // The previous file is no longer used
  if (existing?.storage_path && existing.storage_path !== path) {
    await supabase.storage.from(BUCKET).remove([existing.storage_path]);
  }
  return publicUrl(path, updatedAt);
}

/**
 * Locked picture: the athlete picks a new one and sends it to the coach for approval.
 * Returns false if cancelled.
 */
export async function requestProfilePhotoChange(
  userId: string,
  athlete: { id: number | null; name: string }
): Promise<boolean> {
  const asset = await pickSquarePhoto();
  if (!asset) return false;
  await requireOneFace(asset.uri);
  const ext = (asset.uri.split('.').pop() || 'jpg').toLowerCase().split('?')[0] === 'png' ? 'png' : 'jpg';
  const path = `${userId}/request-${Date.now()}.${ext}`;
  await uploadPhoto(path, asset);
  const { error } = await supabase.from('tbl_profile_photo_requests').insert({
    user_id: userId,
    athlete_id: athlete.id,
    athlete_name: maskFullName(athlete.name),
    storage_path: path,
  });
  if (error) {
    await supabase.storage.from(BUCKET).remove([path]);
    throw error;
  }
  return true;
}

/** A picture change waiting for the coach. */
export interface PhotoChangeRequest {
  id: number;
  userId: string;
  athleteId: number | null;
  athleteName: string;
  createdAt: string;
  currentUrl: string | null;
  newUrl: string;
}

/** Pending picture changes, for the coach. */
export async function getPendingPhotoRequests(): Promise<PhotoChangeRequest[]> {
  const { data, error } = await supabase
    .from('tbl_profile_photo_requests')
    .select('id, user_id, athlete_id, athlete_name, storage_path, created_at')
    .eq('status', 'pending')
    .order('created_at', { ascending: true });
  if (error || !data) return [];
  const [current, realNames] = await Promise.all([
    getProfilePhotoUrls(data.map((r: any) => String(r.user_id))),
    getAthleteRealNames(),
  ]);
  return data.map((r: any) => ({
    id: Number(r.id),
    userId: String(r.user_id),
    athleteId: r.athlete_id ?? null,
    athleteName: realNameOr(realNames, r.athlete_id, r.athlete_name || 'Athlete'),
    createdAt: r.created_at,
    currentUrl: current.get(String(r.user_id)) ?? null,
    newUrl: publicUrl(r.storage_path, r.created_at),
  }));
}

/** The coach approves (the new picture replaces the old one) or rejects a change. */
export async function reviewPhotoRequest(id: number, approve: boolean): Promise<void> {
  const { error } = await supabase.rpc('review_profile_photo_request', {
    p_request_id: id,
    p_approve: approve,
  });
  if (error) throw error;
}

/** Deletes the user's profile photo file and its database record (not once it's locked). */
export async function removeProfilePhoto(userId: string): Promise<void> {
  const { data } = await supabase
    .from('tbl_profile_photos')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle();
  if ((data as any)?.locked_at) {
    throw new Error('Your profile picture is locked for face checks. Request a change from your coach.');
  }
  const { error } = await supabase.from('tbl_profile_photos').delete().eq('user_id', userId);
  if (error) throw error;
  if (data?.storage_path) {
    await supabase.storage.from(BUCKET).remove([data.storage_path]);
  }
}
