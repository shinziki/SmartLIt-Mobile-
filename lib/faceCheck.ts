/**
 * Asks for a face check from anywhere in the app (check-in, session start, the watch put
 * back on, identity checks during a session). FaceCheckModal, mounted once in the root
 * layout, shows the camera and answers.
 */

export type FaceCheckFailure =
  | 'face_mismatch'
  | 'no_face'
  | 'no_profile_photo'
  | 'no_face_in_photo'
  | 'needs_internet'
  | 'camera_denied'
  | 'camera_unavailable'
  | 'cancelled';

export type FaceCheckResult = { ok: true } | { ok: false; reason: FaceCheckFailure; message: string };

export interface FaceCheckRequest {
  id: number;
  prompt: string;
}

let current: (FaceCheckRequest & { resolve: (r: FaceCheckResult) => void }) | null = null;
let nextId = 1;
const listeners = new Set<(r: FaceCheckRequest | null) => void>();

function emit() {
  const r = current ? { id: current.id, prompt: current.prompt } : null;
  listeners.forEach((l) => l(r));
}

export const FACE_CHECK_MESSAGES: Record<FaceCheckFailure, string> = {
  face_mismatch: "Your face doesn't match your profile picture. Only the athlete can verify.",
  no_face: "Couldn't see your face clearly. Face the camera in good light and try again.",
  no_profile_photo: 'Add a profile picture (a clear photo of your face) in your Profile first.',
  no_face_in_photo:
    'Your profile picture has no clear face. Change it in your Profile to a clear photo of your face (if it’s locked, your coach approves the change).',
  needs_internet: 'Connect to the internet once so your profile picture can be prepared for face checks.',
  camera_denied: 'Allow camera access in your phone settings to verify with your face.',
  camera_unavailable:
    "The camera didn't start. Close any other app using the camera, wait a few seconds and try again.",
  cancelled: 'Face check was cancelled.',
};

export const fail = (reason: FaceCheckFailure): FaceCheckResult => ({
  ok: false,
  reason,
  message: FACE_CHECK_MESSAGES[reason],
});

/** Shows the face check and resolves with the result. A newer request replaces an open one. */
export function requestFaceCheck(prompt: string): Promise<FaceCheckResult> {
  if (current) current.resolve(fail('cancelled'));
  return new Promise((resolve) => {
    current = { id: nextId++, prompt, resolve };
    emit();
  });
}

/** Called by FaceCheckModal with the outcome of request `id`. */
export function finishFaceCheck(id: number, result: FaceCheckResult) {
  if (!current || current.id !== id) return;
  const { resolve } = current;
  current = null;
  emit();
  resolve(result);
}

export function subscribeFaceCheck(l: (r: FaceCheckRequest | null) => void): () => void {
  listeners.add(l);
  l(current ? { id: current.id, prompt: current.prompt } : null);
  return () => {
    listeners.delete(l);
  };
}
