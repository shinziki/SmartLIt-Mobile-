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
 * Clear straight-on shots compared with the profile picture before calling it a mismatch.
 * Dark or blurred shots are retaken and don't count.
 */
const MATCH_ATTEMPTS = 5;
/** The last few clear shots are also combined into one steadier fingerprint. */
const AVERAGE_OF = 3;
/** Turned-head shots tried before giving up on the "same person" step. */
const TURN_ATTEMPTS = 3;
/**
 * After this many dark / blurred shots in a row the frame is used anyway (some cheap
 * cameras never get sharper or brighter), with the exposure evened out.
 */
const MAX_QUALITY_RETRIES = 4;
/**
 * A shot this close below the threshold counts as half an attempt: on a low-end camera
 * it's usually the right person in poor conditions, so it gets more tries.
 */
const NEAR_MISS_MARGIN = 0.06;
/** The face must fill at least this much of the picture's width (wide-angle front cameras: keep low). */
const MIN_FACE_WIDTH = 0.2;
/** Head turned at least this many degrees counts as the "turn your head" step. */
const TURN_DEGREES = 20;
/** "Looking straight" = turned less than this. */
const STRAIGHT_DEGREES = 12;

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
    setScreenLight(false);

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
      const clearFps: Float32Array[] = [];
      let straightFp: Float32Array | null = null;
      let phase: 'straight' | 'turn' = 'straight';
      if (__DEV__) console.log('[faceCheck] start');

      while (!cancelled) {
        if (Date.now() - startedAt > TIMEOUT_MS) return finish(fail('no_face'));
        const cam = cameraRef.current;
        if (!cam) {
          await new Promise((r) => setTimeout(r, 200));
          continue;
        }
        let shot;
        try {
          // Higher quality keeps more detail from low-end front cameras (less JPEG blur)
          // 0.7: still plenty of detail for a 112 px face, and noticeably quicker to save on
          // slow phones (more tries before the time runs out)
          shot = await cam.takePictureAsync({ quality: 0.7, shutterSound: false, skipProcessing: false });
        } catch {
          await new Promise((r) => setTimeout(r, 300));
          continue;
        }
        if (cancelled || !shot) return;
        const image = await prepareImage(shot.uri, 720);
        const faces = await detectFaces(image);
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
          sample = await faceSample(image, face);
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
          clearFps.push(fp);
          // Best of: this shot, or the last few clear shots combined
          const avg = clearFps.length >= 2 ? averageFingerprint(clearFps.slice(-AVERAGE_OF)) : null;
          const score = Math.max(matchToProfile(fp, profile), avg ? matchToProfile(avg, profile) : -1);
          if (__DEV__) console.log('[faceCheck] profile match', score.toFixed(3));
          if (score >= FACE_MATCH_THRESHOLD) {
            straightFp = averageFingerprint(clearFps.slice(-AVERAGE_OF)) ?? fp;
            phase = 'turn';
            setStep('turn');
            setHint('Now slowly turn your head to the side');
            continue;
          }
          attempts += score >= FACE_MATCH_THRESHOLD - NEAR_MISS_MARGIN ? 0.5 : 1;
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
    };
    // One run per request; permission is read at the start of the run
  }, [request?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!request) return null;

  return (
    <Modal visible animationType="slide" onRequestClose={() => finishFaceCheck(request.id, fail('cancelled'))}>
      <View style={[styles.root, screenLight && styles.rootLit]}>
        <Text variant="titleLarge" style={[styles.title, screenLight && styles.textOnLight]}>
          Face check
        </Text>
        <Text style={[styles.prompt, screenLight && styles.textOnLight]}>{request.prompt}</Text>

        <View style={styles.cameraWrap}>
          {permission?.granted ? (
            <CameraView
              ref={cameraRef}
              style={StyleSheet.absoluteFill}
              facing="front"
              animateShutter={false}
              onCameraReady={() => setCameraReady(true)}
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
