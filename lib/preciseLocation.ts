import * as Location from 'expo-location';

/**
 * The phone's actual position from GPS, not a Wi-Fi / mobile-network estimate.
 *
 * getCurrentPositionAsync with Balanced accuracy returns whatever the network places the
 * phone at (often 30-100+ m off, and different on Wi-Fi than on mobile data), so the
 * coach's "my location" pin landed somewhere else each time (pilot 2026-11-27). This
 * listens to GPS at its highest accuracy and keeps the most precise fix, finishing early
 * once one is good enough.
 */

export interface PreciseFix {
  latitude: number;
  longitude: number;
  /** Radius of uncertainty (m); null when the phone didn't say */
  accuracy: number | null;
}

/** Good enough to stop listening early (m). */
const TARGET_ACCURACY_M = 10;
/** Listen at most this long (ms), then use the best fix so far. */
const MAX_WAIT_MS = 20_000;
/** Fixes older than this (cached from before) aren't the phone's position now. */
const MAX_FIX_AGE_MS = 10_000;

export async function getPreciseLocation(
  opts: {
    targetAccuracyM?: number;
    maxWaitMs?: number;
    /** Each better fix while it waits (to move the pin as it sharpens) */
    onProgress?: (fix: PreciseFix) => void;
  } = {}
): Promise<PreciseFix | null> {
  const target = opts.targetAccuracyM ?? TARGET_ACCURACY_M;
  const maxWait = opts.maxWaitMs ?? MAX_WAIT_MS;

  const { status } = await Location.requestForegroundPermissionsAsync();
  if (status !== 'granted') return null;
  // Android: ask to switch on precise location (GPS) if it's off
  await Location.enableNetworkProviderAsync().catch(() => undefined);

  return new Promise<PreciseFix | null>((resolve) => {
    let best: PreciseFix | null = null;
    let done = false;
    let sub: Location.LocationSubscription | null = null;

    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      sub?.remove();
      resolve(best);
    };
    const timer = setTimeout(finish, maxWait);

    Location.watchPositionAsync(
      { accuracy: Location.Accuracy.BestForNavigation, timeInterval: 1000, distanceInterval: 0 },
      (pos) => {
        if (done) return;
        if ((pos as any).mocked === true) return;
        if (pos.timestamp != null && Date.now() - pos.timestamp > MAX_FIX_AGE_MS) return;
        const acc = pos.coords.accuracy ?? null;
        if (best && best.accuracy != null && (acc == null || acc >= best.accuracy)) return;
        best = { latitude: pos.coords.latitude, longitude: pos.coords.longitude, accuracy: acc };
        opts.onProgress?.(best);
        if (acc != null && acc <= target) finish();
      }
    )
      .then((s) => {
        sub = s;
        if (done) s.remove();
      })
      .catch(finish);
  });
}
