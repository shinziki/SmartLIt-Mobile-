import { CameraView, useCameraPermissions } from 'expo-camera';
import React, { useEffect, useRef, useState } from 'react';
import { Modal, StyleSheet, View } from 'react-native';
import { ActivityIndicator, Button, Icon, Text } from 'react-native-paper';

import {
  fail,
  FaceCheckRequest,
  FaceCheckResult,
  finishFaceCheck,
  subscribeFaceCheck,
} from '@/lib/faceCheck';
import {
  averageFingerprint,
  detectFaces,
  FACE_MATCH_THRESHOLD,
  faceSample,
  getProfileFace,
  lockProfilePhoto,
  matchToProfile,
  MAX_FACE_BRIGHTNESS,
  MIN_FACE_BRIGHTNESS,
  MIN_FACE_SHARPNESS,
  prepareImage,
  rememberLiveFace,
  SAME_PERSON_THRESHOLD,
  similarity,
} from '@/lib/faceMatch';

/** Give up after this long without a usable face (slow phones need a little longer). */
const TIMEOUT_MS = 45_000;
/**
 * Straight-on shots that don't match the profile picture before calling it a mismatch.
 * Dark or blurred shots are retaken and don't count.
 */
const MATCH_ATTEMPTS = 5;
/**
 * Straight-on shots in a row that must EACH match the profile picture to pass. One lucky
 * shot isn't enough: someone else can score above the threshold once by chance, but
 * hardly twice in a row, while the athlete matches shot after shot.
 */
const PASS_STREAK = 2;
/**
 * Shots that couldn't be processed (camera / face detection / model error) before giving
 * up. One bad shot used to end the whole check at once.
 */
const MAX_FRAME_ERRORS = 6;
/** Turned-head shots tried before giving up on the "same person" step. */
const TURN_ATTEMPTS = 3;
/**
 * After this many dark / blurred shots in a row the frame is used anyway (some cheap
 * cameras never get sharper or brighter), with the exposure evened out.
 */
const MAX_QUALITY_RETRIES = 4;
/** The face must fill at least this much of the picture's width (wide-angle front cameras: keep low). */
const MIN_FACE_WIDTH = 0.2;
/** Head turned at least this many degrees counts as the "turn your head" step. */
const TURN_DEGREES = 20;
/** "Looking straight" = turned less than this. */
const STRAIGHT_DEGREES = 12;
/**
 * A photo that takes longer than this is given up on. On Android the camera's photo request
 * can never return (camera not ready yet, or stuck after an earlier check): without a limit
 * the check froze on "Look straight at the camera" and its overall time limit never fired.
 */
const SHOT_TIMEOUT_MS = 4_000;
/** After this many stuck photos in a row the camera is restarted. */
const STALLS_BEFORE_RESTART = 2;
/**
 * A camera that hasn't said it's ready after this long is stuck (a black preview: it can
 * happen when the camera from the last check is still being let go). It is restarted
 * rather than left black until the overall time limit ends the check.
 */
const CAMERA_READY_TIMEOUT_MS = 6_000;
/** Camera restarts (for not starting or stuck photos) before giving up with "camera didn't start". */
const MAX_CAMERA_RESTARTS = 3;
/**
 * The camera is mounted once the modal has finished sliding in (onShow), never during the
 * animation (a camera started mid-animation can stay black). In case onShow doesn't come
 * (a request replacing an open one keeps the modal up), it is mounted after this long.
 */
const SHOW_FALLBACK_MS = 800;

/** Resolves with the promise's value, or null if it takes longer than `ms`. */
function within<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => resolve(null), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      }
    );
  });
}

type Step = 'loading' | 'straight' | 'turn' | 'done';

/**
 * Face check: the live face must match the athlete's profile picture.
 *   1. Look straight at the camera -> compared with the profile picture
 *   2. Turn your head -> a printed photo or a still picture can't do this
 * Everything runs on the phone, so it also works without internet.
 * Mounted once in the root layout; opened through requestFaceCheck().
 */
export default function FaceCheckModal() {
  const [request, setRequest] = useState<FaceCheckRequest | null>(null);
  const [permission, requestPermission] = useCameraPermissions();
  const [step, setStep] = useState<Step>('loading');
  const [hint, setHint] = useState('');
  const [cameraReady, setCameraReady] = useState(false);
  // Read by the check loop (state updates don't reach a running loop)
  const cameraReadyRef = useRef(false);
  // Changing it mounts a fresh camera (after photos got stuck)
  const [cameraKey, setCameraKey] = useState(0);
  // The modal is up (see SHOW_FALLBACK_MS): only then is the camera mounted
  const [shown, setShown] = useState(false);
  // Dark room: the screen turns white around the camera to light the face
  const [screenLight, setScreenLight] = useState(false);
  const cameraRef = useRef<CameraView>(null);

  useEffect(() => subscribeFaceCheck(setRequest), []);

  useEffect(() => {
    if (!request) return;
    let cancelled = false;
    const finish = (r: FaceCheckResult) => {
      if (cancelled) return;
      cancelled = true;
      setStep('done');
      finishFaceCheck(request.id, r);
    };

    setStep('loading');
    setHint('Preparing…');
    setCameraReady(false);
    cameraReadyRef.current = false;
    // A fresh camera for every check: one left over from the last check can be stuck. It is
    // mounted once the modal is up (onShow), so it starts once, not mid-animation and again
    setCameraKey((k) => k + 1);
    setShown(false);
    const showFallback = setTimeout(() => setShown(true), SHOW_FALLBACK_MS);
    setScreenLight(false);
    let restarts = 0;
    let notReadySince = Date.now();
    /** Mounts a fresh camera; false once it has been restarted too often (give up). */
    const restartCamera = (why: string) => {
      if (restarts >= MAX_CAMERA_RESTARTS) return false;
      restarts += 1;
      if (__DEV__) console.log('[faceCheck] camera restart', restarts, why);
      cameraReadyRef.current = false;
      setCameraReady(false);
      setCameraKey((k) => k + 1);
      notReadySince = Date.now();
      setHint('Restarting the camera…');
      return true;
    };

    (async () => {
      // Camera permission
      let granted = permission?.granted ?? false;
      if (!granted) granted = (await requestPermission()).granted;
      if (!granted) return finish(fail('camera_denied'));

      // The profile picture to compare with (prepared earlier, works offline)
      const profile = await getProfileFace();
      if ('error' in profile) return finish(fail(profile.error));
      if (cancelled) return;

      setStep('straight');
      setHint('Look straight at the camera');
      const startedAt = Date.now();
      let attempts = 0;
      let turnAttempts = 0;
      let poorInARow = 0;
      // Straight shots in a row that matched the profile picture (see PASS_STREAK)
      let streak: Float32Array[] = [];
      let straightFp: Float32Array | null = null;
      let phase: 'straight' | 'turn' = 'straight';
      let stalls = 0;
      let frameErrors = 0;
      // A shot that couldn't be processed is retaken; only many of them end the check
      const frameFailed = (e: unknown) => {
        frameErrors += 1;
        if (__DEV__) console.log('[faceCheck] frame error', frameErrors, e);
        return frameErrors >= MAX_FRAME_ERRORS;
      };
      if (__DEV__) console.log('[faceCheck] start');
      // The camera's time to get ready starts now (not while the profile picture loaded)
      notReadySince = Date.now();

      while (!cancelled) {
        if (Date.now() - startedAt > TIMEOUT_MS) return finish(fail('no_face'));
        const cam = cameraRef.current;
        // Photos only once the camera says it's ready (before that they can hang for good)
        if (!cam || !cameraReadyRef.current) {
          // Never ready: a black preview. Restart it, and after a few tries say the camera
          // didn't start (not "couldn't see your face", which sent athletes the wrong way)
          if (Date.now() - notReadySince > CAMERA_READY_TIMEOUT_MS && !restartCamera('not ready')) {
            return finish(fail('camera_unavailable'));
          }
          await new Promise((r) => setTimeout(r, 200));
          continue;
        }
        notReadySince = Date.now();
        let shot;
        try {
          // Higher quality keeps more detail from low-end front cameras (less JPEG blur)
          // 0.7: still plenty of detail for a 112 px face, and noticeably quicker to save on
          // slow phones (more tries before the time runs out)
          shot = await within(
            cam.takePictureAsync({ quality: 0.7, shutterSound: false, skipProcessing: false }),
            SHOT_TIMEOUT_MS
          );
        } catch {
          await new Promise((r) => setTimeout(r, 300));
          continue;
        }
        if (cancelled) return;
        if (!shot) {
          // The photo never came: after a couple, restart the camera and wait until it's ready
          stalls += 1;
          if (__DEV__) console.log('[faceCheck] photo stuck', stalls);
          if (stalls >= STALLS_BEFORE_RESTART) {
            stalls = 0;
            if (!restartCamera('photos stuck')) return finish(fail('camera_unavailable'));
          }
          continue;
        }
        stalls = 0;
        let image: Awaited<ReturnType<typeof prepareImage>>;
        let faces: Awaited<ReturnType<typeof detectFaces>>;
        try {
          image = await prepareImage(shot.uri, 720);
          faces = await detectFaces(image);
        } catch (e) {
          if (cancelled) return;
          if (frameFailed(e)) return finish(fail('no_face'));
          continue;
        }
        if (cancelled) return;

        if (faces.length === 0) {
          setHint(phase === 'straight' ? 'Look straight at the camera' : 'Keep your face in the frame');
          continue;
        }
        if (faces.length > 1) {
          setHint('Only you should be in the picture');
          continue;
        }
        const face = faces[0];
        if (face.frame.width < image.width * MIN_FACE_WIDTH) {
          setHint('Move the phone closer to your face');
          continue;
        }
        const yaw = face.rotationY ?? 0;

        // Usable frame? A dark or blurred frame is retaken rather than counted as a mismatch
        const usableYaw = phase === 'straight' ? Math.abs(yaw) <= STRAIGHT_DEGREES : Math.abs(yaw) >= TURN_DEGREES;
        let sample: Awaited<ReturnType<typeof faceSample>> | null = null;
        if (usableYaw) {
          try {
            sample = await faceSample(image, face);
          } catch (e) {
            if (cancelled) return;
            if (frameFailed(e)) return finish(fail('no_face'));
            continue;
          }
          if (cancelled) return;
          if (__DEV__) {
            console.log(
              `[faceCheck] light ${sample.brightness.toFixed(0)} sharp ${sample.sharpness.toFixed(1)} yaw ${yaw.toFixed(0)}`
            );
          }
          const dark = sample.brightness < MIN_FACE_BRIGHTNESS;
          const bright = sample.brightness > MAX_FACE_BRIGHTNESS;
          const blurred = sample.sharpness < MIN_FACE_SHARPNESS;
          if (dark) setScreenLight(true);
          if ((dark || bright || blurred) && poorInARow < MAX_QUALITY_RETRIES) {
            poorInARow += 1;
            setHint(
              dark
                ? 'Too dark: face a light (the screen is now lighting your face)'
                : bright
                  ? 'Too bright: turn away from the light'
                  : 'Hold the phone still'
            );
            continue;
          }
          poorInARow = 0;
        }

        if (phase === 'straight') {
          if (Math.abs(yaw) > STRAIGHT_DEGREES) {
            setHint('Look straight at the camera');
            continue;
          }
          const eyesOpen =
            (face.leftEyeOpenProbability ?? 1) > 0.4 && (face.rightEyeOpenProbability ?? 1) > 0.4;
          if (!eyesOpen) {
            setHint('Keep your eyes open');
            continue;
          }
          const fp = sample!.fp;
          // This shot on its own must match: no "best of" with other shots or averages
          const score = matchToProfile(fp, profile);
          if (__DEV__) console.log('[faceCheck] profile match', score.toFixed(3), 'in a row', streak.length);
          if (score >= FACE_MATCH_THRESHOLD) {
            streak.push(fp);
            if (streak.length < PASS_STREAK) {
              setHint('Hold still, looking straight at the camera');
              continue;
            }
            // Only matching shots make up the reference for the turned-head step
            straightFp = averageFingerprint(streak) ?? fp;
            phase = 'turn';
            setStep('turn');
            setHint('Now slowly turn your head to the side');
            continue;
          }
          // Not a match: matching shots must come in a row, so start counting again
          streak = [];
          attempts += 1;
          if (attempts >= MATCH_ATTEMPTS) return finish(fail('face_mismatch'));
          setHint(
            attempts >= 2
              ? 'Hold the phone at eye level, face fully in view'
              : 'Hold still, looking straight at the camera'
          );
          continue;
        }

        // phase === 'turn'
        if (Math.abs(yaw) < TURN_DEGREES) {
          setHint('Turn your head a little more to the side');
          continue;
        }
        const turnedFp = sample!.fp;
        // Same person as the straight shot (or, failing that, still the profile picture)
        const same = Math.max(
          straightFp ? similarity(turnedFp, straightFp) : 0,
          matchToProfile(turnedFp, profile)
        );
        if (__DEV__) console.log('[faceCheck] same person (turned)', same.toFixed(3));
        if (same < SAME_PERSON_THRESHOLD) {
          turnAttempts += 1;
          if (turnAttempts >= TURN_ATTEMPTS) return finish(fail('face_mismatch'));
          setHint('Turn slowly, keeping your face in the frame');
          continue;
        }
        lockProfilePhoto();
        // This phone's camera view of the athlete: a reference for quicker checks next time
        if (straightFp) rememberLiveFace(profile, straightFp).catch(() => undefined);
        return finish({ ok: true });
      }
    })().catch(() => finish(fail('no_face')));

    return () => {
      cancelled = true;
      clearTimeout(showFallback);
    };
    // One run per request; permission is read at the start of the run
  }, [request?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!request) return null;

  return (
    <Modal
      visible
      animationType="slide"
      onShow={() => setShown(true)}
      onRequestClose={() => finishFaceCheck(request.id, fail('cancelled'))}
    >
      <View style={[styles.root, screenLight && styles.rootLit]}>
        <Text variant="titleLarge" style={[styles.title, screenLight && styles.textOnLight]}>
          Face check
        </Text>
        <Text style={[styles.prompt, screenLight && styles.textOnLight]}>{request.prompt}</Text>

        <View style={styles.cameraWrap}>
          {permission?.granted && shown ? (
            <CameraView
              key={cameraKey}
              ref={cameraRef}
              style={StyleSheet.absoluteFill}
              facing="front"
              animateShutter={false}
              onCameraReady={() => {
                cameraReadyRef.current = true;
                setCameraReady(true);
              }}
            />
          ) : null}
          {(!cameraReady || step === 'loading') && (
            <View style={styles.center}>
              <ActivityIndicator color="#FFFFFF" />
            </View>
          )}
        </View>

        <View style={styles.steps}>
          <StepRow done={step === 'turn' || step === 'done'} active={step === 'straight'} label="Look straight at the camera" />
          <StepRow done={step === 'done'} active={step === 'turn'} label="Turn your head to the side" />
        </View>
        <Text style={[styles.hint, screenLight && styles.hintOnLight]}>{hint}</Text>
        <Text style={styles.note}>Your face is compared with your profile picture on this phone.</Text>

        <Button
          mode="text"
          textColor={screenLight ? '#0F172A' : '#FFFFFF'}
          onPress={() => finishFaceCheck(request.id, fail('cancelled'))}
        >
          Cancel
        </Button>
      </View>
    </Modal>
  );
}

function StepRow({ done, active, label }: { done: boolean; active: boolean; label: string }) {
  return (
    <View style={styles.stepRow}>
      <Icon
        source={done ? 'check-circle' : active ? 'circle-slice-5' : 'circle-outline'}
        size={18}
        color={done ? '#4ADE80' : active ? '#FDE68A' : '#64748B'}
      />
      <Text style={[styles.stepText, { color: done || active ? '#FFFFFF' : '#94A3B8' }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0B1220', alignItems: 'center', paddingTop: 56, paddingHorizontal: 16 },
  // White screen = a soft front light for the face in a dark room
  rootLit: { backgroundColor: '#FFFFFF' },
  textOnLight: { color: '#0F172A' },
  hintOnLight: { color: '#B45309' },
  title: { color: '#FFFFFF', fontWeight: '800' },
  prompt: { color: '#CBD5E1', marginTop: 4, textAlign: 'center' },
  cameraWrap: {
    width: 260,
    height: 260,
    borderRadius: 130,
    overflow: 'hidden',
    marginTop: 24,
    backgroundColor: '#111827',
    borderWidth: 3,
    borderColor: '#1D4ED8',
  },
  center: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  steps: { marginTop: 24, gap: 8, alignSelf: 'stretch', paddingHorizontal: 24 },
  stepRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  stepText: { fontSize: 15, fontWeight: '600' },
  hint: { color: '#FDE68A', fontSize: 16, fontWeight: '700', marginTop: 20, textAlign: 'center', minHeight: 22 },
  note: { color: '#64748B', fontSize: 12, marginTop: 12, textAlign: 'center' },
});
