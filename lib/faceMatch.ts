import AsyncStorage from '@react-native-async-storage/async-storage';
import FaceDetection, { Face } from '@react-native-ml-kit/face-detection';
import { File, Paths } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { decode as decodeJpeg } from 'jpeg-js';
import { loadTensorflowModel, TensorflowModel } from 'react-native-fast-tflite';

import { supabase } from './supabase';

/**
 * Face matching on the phone, against the athlete's profile picture.
 *
 *   1. Find the face and its eyes (Google ML Kit, bundled in the app: works offline)
 *   2. Turn the face so the eyes are level, crop it to 112 x 112, even out a too dark /
 *      too bright exposure, and turn it into a 192-number "face fingerprint" with
 *      MobileFaceNet (assets/models/mobilefacenet.tflite, runs on the phone)
 *   3. Compare two fingerprints: cosine similarity, 1 = identical
 *
 * Each sample also reports its brightness and sharpness, so a dark or blurry frame from a
 * low-end front camera is retaken instead of being counted as "not the same person".
 *
 * The profile picture's fingerprint is worked out once while online and kept on the
 * phone, so face checks also work at a venue without internet.
 */

/** Similarity at or above this = same person. Raise to be stricter, lower if real athletes fail. */
export const FACE_MATCH_THRESHOLD = 0.55;

/**
 * Adaptive references ("live templates"): after a confident pass, the live face from this
 * phone's own front camera is kept as an extra reference. A cheap front camera's pictures
 * look quite different from the profile picture (often taken with a better camera), but
 * very much like its own earlier pictures, so later checks pass at the first try.
 *
 * Safeguards so a reference can't drift to someone else:
 *   - only added when the face matched the profile picture itself, clearly
 *   - matching a live reference must be closer (LIVE_MATCH_THRESHOLD) and the face must
 *     still look like the profile picture (LIVE_PROFILE_FLOOR)
 *   - cleared whenever the profile picture changes
 */
export const LIVE_ENROL_MIN = 0.6;
export const LIVE_MATCH_THRESHOLD = 0.68;
export const LIVE_PROFILE_FLOOR = 0.42;
const MAX_LIVE_TEMPLATES = 5;
const LIVE_TEMPLATES_KEY = '@smartathlete_face_live_v1:';
/** The turned-head shot must look like the same person as the straight shot (looser: it's turned). */
export const SAME_PERSON_THRESHOLD = 0.35;

const INPUT_SIZE = 112;
/** v2: eye-aligned, exposure-corrected fingerprints. v1 (unaligned) is still used offline. */
const TEMPLATE_KEY = '@smartathlete_face_template_v2:';
const OLD_TEMPLATE_KEY = '@smartathlete_face_template_v1:';

/** Below this average brightness (0-255) the face is too dark to compare reliably. */
export const MIN_FACE_BRIGHTNESS = 50;
/** Above this it's washed out (e.g. facing the sun). */
export const MAX_FACE_BRIGHTNESS = 215;
/** Below this sharpness (edge strength) the frame is blurred (hand moved, or out of focus). */
export const MIN_FACE_SHARPNESS = 18;

let modelPromise: Promise<TensorflowModel> | null = null;
function getModel(): Promise<TensorflowModel> {
  if (!modelPromise) {
    modelPromise = loadTensorflowModel(require('../assets/models/mobilefacenet.tflite')).catch((e) => {
      modelPromise = null;
      throw e;
    });
  }
  return modelPromise;
}

export interface PreparedImage {
  uri: string;
  width: number;
  height: number;
}

/** Re-saves an image upright (orientation baked in) and small enough to process quickly. */
export async function prepareImage(uri: string, maxWidth = 720): Promise<PreparedImage> {
  const ctx = ImageManipulator.manipulate(uri);
  ctx.resize({ width: maxWidth });
  const ref = await ctx.renderAsync();
  const saved = await ref.saveAsync({ format: SaveFormat.JPEG, compress: 0.9 });
  return { uri: saved.uri, width: saved.width, height: saved.height };
}

export async function detectFaces(image: PreparedImage): Promise<Face[]> {
  return FaceDetection.detect(image.uri, {
    performanceMode: 'accurate',
    classificationMode: 'all',
    // Eye positions, to turn the face upright before comparing
    landmarkMode: 'all',
    minFaceSize: 0.15,
  });
}

/** Tilt of the line between the eyes, in degrees (0 = level; positive = clockwise). */
function eyeTilt(face: Face): number {
  const a = face.landmarks?.leftEye?.position;
  const b = face.landmarks?.rightEye?.position;
  if (!a || !b) return 0;
  const [p1, p2] = a.x <= b.x ? [a, b] : [b, a];
  const deg = (Math.atan2(p2.y - p1.y, p2.x - p1.x) * 180) / Math.PI;
  return Math.max(-35, Math.min(35, deg));
}

/** The biggest face, or null when there's none. */
export function largestFace(faces: Face[]): Face | null {
  return faces.reduce<Face | null>(
    (best, f) => (!best || f.frame.width * f.frame.height > best.frame.width * best.frame.height ? f : best),
    null
  );
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function l2normalize(v: Float32Array): Float32Array {
  let sum = 0;
  for (let i = 0; i < v.length; i++) sum += v[i] * v[i];
  const n = Math.sqrt(sum) || 1;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
  return out;
}

/** Cosine similarity of two normalized fingerprints (1 = identical, ~0 = unrelated). */
export function similarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let dot = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) dot += a[i] * b[i];
  return dot;
}

export interface FaceSample {
  fp: Float32Array;
  /** Average brightness of the face, 0-255 */
  brightness: number;
  /** Edge strength: low = blurred */
  sharpness: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/**
 * The face, upright (eyes level) and square, as a 112 x 112 picture. A tilted head is
 * turned back first: MobileFaceNet compares upright faces far more reliably.
 */
function cropFace(image: PreparedImage, face: Face, mirror: boolean) {
  const { left, top, width, height } = face.frame;
  const side = Math.min(Math.max(width, height) * 1.1, image.width, image.height);
  const cx = left + width / 2;
  const cy = top + height / 2;
  const tilt = eyeTilt(face);
  const ctx = ImageManipulator.manipulate(image.uri);

  if (Math.abs(tilt) < 2) {
    const originX = Math.round(clamp(cx - side / 2, 0, image.width - side));
    const originY = Math.round(clamp(cy - side / 2, 0, image.height - side));
    ctx.crop({ originX, originY, width: Math.floor(side), height: Math.floor(side) });
  } else {
    // A bigger square around the face, turned so the eyes are level, then the face cut out
    const big = Math.min(side * 1.45, image.width, image.height);
    const bx = Math.round(clamp(cx - big / 2, 0, image.width - big));
    const by = Math.round(clamp(cy - big / 2, 0, image.height - big));
    const bs = Math.floor(big);
    ctx.crop({ originX: bx, originY: by, width: bs, height: bs });
    ctx.rotate(-tilt); // positive = clockwise
    // Where the face center ended up after turning (the canvas grows to fit)
    const t = (-tilt * Math.PI) / 180;
    const cos = Math.cos(t);
    const sin = Math.sin(t);
    const dx = cx - (bx + bs / 2);
    const dy = cy - (by + bs / 2);
    const W = bs * (Math.abs(cos) + Math.abs(sin));
    const fx = W / 2 + dx * cos - dy * sin;
    const fy = W / 2 + dx * sin + dy * cos;
    const s = Math.min(side, W);
    ctx.crop({
      originX: Math.round(clamp(fx - s / 2, 0, W - s)),
      originY: Math.round(clamp(fy - s / 2, 0, W - s)),
      width: Math.floor(s),
      height: Math.floor(s),
    });
  }
  ctx.resize({ width: INPUT_SIZE, height: INPUT_SIZE });
  if (mirror) ctx.flip('horizontal');
  return ctx;
}

/** Face fingerprint of `face` in `image` (optionally mirrored). */
export async function faceFingerprint(image: PreparedImage, face: Face, mirror = false): Promise<Float32Array> {
  return (await faceSample(image, face, mirror)).fp;
}

/** Face fingerprint plus how usable the frame is (brightness, sharpness). */
export async function faceSample(image: PreparedImage, face: Face, mirror = false): Promise<FaceSample> {
  const ctx = cropFace(image, face, mirror);
  const ref = await ctx.renderAsync();
  const saved = await ref.saveAsync({ format: SaveFormat.JPEG, compress: 1, base64: true });
  if (!saved.base64) throw new Error('Could not read the face image');

  const { data, width: w, height: h } = decodeJpeg(base64ToBytes(saved.base64), {
    useTArray: true,
    formatAsRGBA: true,
  });
  if (w !== INPUT_SIZE || h !== INPUT_SIZE) throw new Error('Unexpected face image size');

  // Brightness and sharpness, from the middle of the face (less hair / background)
  const N = INPUT_SIZE;
  const gray = new Float32Array(N * N);
  for (let i = 0, p = 0; i < N * N; i++, p += 4) gray[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
  let sum = 0;
  let cnt = 0;
  let lapSum = 0;
  let lapSq = 0;
  const m0 = Math.round(N * 0.2);
  const m1 = Math.round(N * 0.8);
  for (let y = m0; y < m1; y++) {
    for (let x = m0; x < m1; x++) {
      const i = y * N + x;
      sum += gray[i];
      const lap = 4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - N] - gray[i + N];
      lapSum += lap;
      lapSq += lap * lap;
      cnt++;
    }
  }
  const brightness = sum / cnt;
  const lapMean = lapSum / cnt;
  const sharpness = Math.sqrt(Math.max(0, lapSq / cnt - lapMean * lapMean));

  // A dark (cheap front camera indoors) or washed-out face is brought back towards normal
  // exposure, so lighting matters less than the face itself
  const gain = brightness < 95 || brightness > 170 ? clamp(128 / Math.max(brightness, 1), 0.75, 2.2) : 1;

  // RGB, scaled to about -1..1 as MobileFaceNet expects
  const input = new Float32Array(N * N * 3);
  for (let p = 0, q = 0; p < data.length; p += 4) {
    input[q++] = (clamp(data[p] * gain, 0, 255) - 128) / 128;
    input[q++] = (clamp(data[p + 1] * gain, 0, 255) - 128) / 128;
    input[q++] = (clamp(data[p + 2] * gain, 0, 255) - 128) / 128;
  }
  const model = await getModel();
  const [out] = await model.run([input]);
  return { fp: l2normalize(out as Float32Array), brightness, sharpness };
}

/** One fingerprint from several frames of the same face (steadier than any single frame). */
export function averageFingerprint(fps: Float32Array[]): Float32Array | null {
  if (fps.length === 0) return null;
  const out = new Float32Array(fps[0].length);
  for (const f of fps) for (let i = 0; i < out.length; i++) out[i] += f[i];
  return l2normalize(out);
}

// ─── The athlete's profile picture ─────────────────────────────

export type ProfileFaceError = 'no_profile_photo' | 'no_face_in_photo' | 'needs_internet';

interface StoredTemplate {
  version: string;
  fp: number[];
  fpMirror: number[];
}

export interface ProfileFace {
  fp: Float32Array;
  fpMirror: Float32Array;
  /** Which profile picture (its update time); live references belong to one picture */
  version?: string;
  /** Live references from this phone's camera (see LIVE_ENROL_MIN) */
  live?: Float32Array[];
  userId?: string;
}

interface StoredLive {
  version: string;
  fps: number[][];
}

async function loadLiveTemplates(userId: string, version: string | undefined): Promise<Float32Array[]> {
  if (!version) return [];
  try {
    const raw = await AsyncStorage.getItem(LIVE_TEMPLATES_KEY + userId);
    if (!raw) return [];
    const s = JSON.parse(raw) as StoredLive;
    // A different profile picture: its references no longer apply
    if (s.version !== version) return [];
    return s.fps.map((f) => Float32Array.from(f));
  } catch {
    return [];
  }
}

/**
 * After a passed check: keep this live face as a reference for next time (newest kept),
 * only when it clearly matched the profile picture itself.
 */
export async function rememberLiveFace(profile: ProfileFace, fp: Float32Array): Promise<void> {
  if (!profile.userId || !profile.version) return;
  if (profileScore(fp, profile) < LIVE_ENROL_MIN) return;
  const fps = [...(profile.live ?? []), fp].slice(-MAX_LIVE_TEMPLATES);
  const s: StoredLive = { version: profile.version, fps: fps.map((f) => Array.from(f)) };
  try {
    await AsyncStorage.setItem(LIVE_TEMPLATES_KEY + profile.userId, JSON.stringify(s));
  } catch {}
}

async function signedInUserId(): Promise<string | null> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  return session?.user?.id ?? null;
}

/**
 * Fingerprint of the signed-in athlete's profile picture. Worked out from the picture
 * when it is new or changed (needs internet) and kept on the phone for offline checks.
 */
export async function getProfileFace(): Promise<ProfileFace | { error: ProfileFaceError }> {
  const userId = await signedInUserId();
  if (!userId) return { error: 'no_profile_photo' };
  const key = TEMPLATE_KEY + userId;

  let stored: StoredTemplate | null = null;
  try {
    const raw = await AsyncStorage.getItem(key);
    stored = raw ? (JSON.parse(raw) as StoredTemplate) : null;
  } catch {}
  // Prepared by an older app version (not aligned): still usable while offline
  let oldStored: StoredTemplate | null = null;
  if (!stored) {
    try {
      const raw = await AsyncStorage.getItem(OLD_TEMPLATE_KEY + userId);
      oldStored = raw ? (JSON.parse(raw) as StoredTemplate) : null;
    } catch {}
  }
  const fromStoredBase = (t: StoredTemplate): ProfileFace => ({
    fp: Float32Array.from(t.fp),
    fpMirror: Float32Array.from(t.fpMirror),
    version: t.version,
    userId,
  });
  // Old (v1) templates were made differently: no live references with them
  const live = stored ? await loadLiveTemplates(userId, stored.version) : [];
  const fromStored = (t: StoredTemplate): ProfileFace =>
    t === stored ? { ...fromStoredBase(t), live } : fromStoredBase(t);

  // Which picture is current?
  let row: { storage_path: string; updated_at: string } | null = null;
  try {
    const res = await supabase
      .from('tbl_profile_photos')
      .select('storage_path, updated_at')
      .eq('user_id', userId)
      .maybeSingle();
    if (res.error) throw res.error;
    row = res.data;
  } catch {
    // Offline: use the picture prepared earlier
    if (stored) return fromStored(stored);
    return oldStored ? fromStored(oldStored) : { error: 'needs_internet' };
  }
  if (!row) return { error: 'no_profile_photo' };
  if (stored && stored.version === row.updated_at) return fromStored(stored);

  // New or changed picture: download it and work out its fingerprint
  try {
    const { data } = supabase.storage.from('avatars').getPublicUrl(row.storage_path);
    const file = new File(Paths.cache, `profile-face-${Date.now()}.jpg`);
    const downloaded = await File.downloadFileAsync(`${data.publicUrl}?v=${encodeURIComponent(row.updated_at)}`, file);
    const image = await prepareImage(downloaded.uri, 720);
    const faces = await detectFaces(image);
    const face = largestFace(faces);
    if (!face) return { error: 'no_face_in_photo' };
    const fp = await faceFingerprint(image, face);
    const fpMirror = await faceFingerprint(image, face, true);
    const tpl: StoredTemplate = { version: row.updated_at, fp: Array.from(fp), fpMirror: Array.from(fpMirror) };
    await AsyncStorage.setItem(key, JSON.stringify(tpl)).catch(() => undefined);
    try {
      downloaded.delete();
    } catch {}
    // New picture: references made against the old one don't apply
    return { fp, fpMirror, version: row.updated_at, userId, live: [] };
  } catch {
    if (stored) return fromStored(stored);
    return oldStored ? fromStored(oldStored) : { error: 'needs_internet' };
  }
}

/** How closely a live face matches the profile picture itself (either way round: selfies are mirrored). */
export function profileScore(live: Float32Array, profile: ProfileFace): number {
  return Math.max(similarity(live, profile.fp), similarity(live, profile.fpMirror));
}

/**
 * Whether a live face is the athlete, as a score on the FACE_MATCH_THRESHOLD scale:
 * the profile picture's score, or (when a live reference from this phone matches closely
 * and the face still resembles the profile picture) a passing score from the references.
 */
export function matchToProfile(live: Float32Array, profile: ProfileFace): number {
  const direct = profileScore(live, profile);
  if (direct >= FACE_MATCH_THRESHOLD || !profile.live?.length || direct < LIVE_PROFILE_FLOOR) return direct;
  const bestLive = Math.max(...profile.live.map((r) => similarity(live, r)));
  return bestLive >= LIVE_MATCH_THRESHOLD ? Math.max(direct, FACE_MATCH_THRESHOLD) : direct;
}

/**
 * The picture has now been used for a face check: lock it, so it can't be swapped for
 * someone else's face (changes then need the coach). Best effort; retried next time.
 */
export async function lockProfilePhoto(): Promise<void> {
  try {
    await supabase.rpc('lock_my_profile_photo');
  } catch {}
}

/** Gets the profile picture ready for offline face checks (call while online). */
export function prefetchProfileFace(): void {
  getProfileFace().catch(() => undefined);
}

/** Exactly one clear face in a picture the athlete wants to use as their profile picture. */
export async function checkSingleFace(uri: string): Promise<'ok' | 'none' | 'many'> {
  const image = await prepareImage(uri, 720);
  const faces = await detectFaces(image);
  if (faces.length === 0) return 'none';
  if (faces.length > 1) return 'many';
  return 'ok';
}
