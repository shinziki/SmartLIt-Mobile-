/**
 * SmartAthlete BLE Manager
 *
 * Full BLE client for scanning, connecting, reading the pairing code,
 * and sending confirmation to the Wear OS GATT server.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { drillSetPlan, restAfterDrill, restBetweenSets } from './drillTargets';
import { router } from 'expo-router';
import { PermissionsAndroid, Platform } from 'react-native';
import { BleManager, Device, State } from 'react-native-ble-plx';
import {
  BLE_SERVICE_UUID,
  CONNECTION_TIMEOUT_MS,
  DEVICE_NAME_CHAR_UUID,
  LIVE_TELEMETRY_CHAR_UUID,
  PAIRING_ACCEPTED,
  PAIRING_CODE_CHAR_UUID,
  PAIRING_CONFIRM_CHAR_UUID,
  PAIRING_CONFIRM_VALUE,
  PAIRING_DECLINED,
  PAIRING_IN_USE,
  PAIRING_RESPONSE_CHAR_UUID,
  PING_CMD,
  PING_TIMEOUT_MS,
  PONG_RESP,
  SCAN_TIMEOUT_MS,
  SESSION_END_CMD,
  SESSION_NEXT_DRILL_CMD,
  SESSION_PAUSE_CMD,
  SESSION_REGIME_PREFIX,
  SESSION_RESUME_CMD,
  SESSION_WORKOUT_PREFIX,
  UNLINK_PREFIX,
  UNLINK_REQUEST_VALUE,
  WATCH_ID_CHAR_UUID,
  WATCH_RESPONSE_TIMEOUT_MS,
} from '@/constants/ble';
import { SensorProfile, resolveSensorProfile } from '@/constants/sensorProfiles';
import { trackingService } from '@/lib/trackingService';

let bleManagerInstance: BleManager | null = null;
let activeTelemetryDevice: Device | null = null;

export function getBleManager(): BleManager {
  if (!bleManagerInstance) {
    bleManagerInstance = new BleManager();
  }
  return bleManagerInstance;
}

export function destroyBleManager(): void {
  if (bleManagerInstance) {
    bleManagerInstance.destroy();
    bleManagerInstance = null;
  }
}

export interface DiscoveredWearDevice {
  id: string;
  name: string;
  rssi: number | null;
  rawDevice: Device;
}

/**
 * Request all required Bluetooth permissions based on Android API level.
 */
export async function requestBluetoothPermissions(): Promise<boolean> {
  if (Platform.OS !== 'android') {
    return true;
  }

  const apiLevel =
    typeof Platform.Version === 'number'
      ? Platform.Version
      : parseInt(String(Platform.Version), 10);

  if (apiLevel >= 31) {
    // Android 12+ (API 31+)
    const results = await PermissionsAndroid.requestMultiple([
      PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
      PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
      PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
    ]);

    return (
      results[PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN] ===
        PermissionsAndroid.RESULTS.GRANTED &&
      results[PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT] ===
        PermissionsAndroid.RESULTS.GRANTED
    );
  } else {
    // Android 6-11
    const granted = await PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION
    );
    return granted === PermissionsAndroid.RESULTS.GRANTED;
  }
}

/**
 * Checks whether Bluetooth is powered on and ready.
 */
export async function isBluetoothReady(): Promise<boolean> {
  const manager = getBleManager();
  const state = await manager.state();
  return state === State.PoweredOn;
}

/**
 * Start scanning for Wear OS peripherals advertising SmartAthlete GATT service.
 */
export function scanForWearDevices(
  onDeviceFound: (device: DiscoveredWearDevice) => void,
  onError: (error: Error) => void
): () => void {
  const manager = getBleManager();

  // Scan with service UUID filter + null fallback to find Wear OS watches
  manager.startDeviceScan(
    [BLE_SERVICE_UUID],
    { allowDuplicates: false },
    (error, device) => {
      if (error) {
        onError(error);
        return;
      }

      if (device) {
        const name = device.name || device.localName || 'SmartLit Watch';
        onDeviceFound({
          id: device.id,
          name,
          rssi: device.rssi,
          rawDevice: device,
        });
      }
    }
  );

  // Auto-stop scanning after timeout
  const timeoutId = setTimeout(() => {
    manager.stopDeviceScan();
  }, SCAN_TIMEOUT_MS);

  return () => {
    clearTimeout(timeoutId);
    manager.stopDeviceScan();
  };
}

export function stopBleScan(): void {
  const manager = getBleManager();
  manager.stopDeviceScan();
}

/**
 * Decodes a base64 string to a UTF-8 string without depending on Node global Buffer.
 */
export function base64ToUtf8(base64: string): string {
  if (!base64) return '';

  // 1. Try global Buffer if available
  try {
    const Buf = (typeof global !== 'undefined' && (global as any).Buffer) || require('buffer').Buffer;
    if (Buf) {
      return Buf.from(base64, 'base64').toString('utf-8');
    }
  } catch {}

  // 2. Try atob + TextDecoder
  try {
    if (typeof atob === 'function') {
      const binary = atob(base64);
      if (typeof TextDecoder !== 'undefined') {
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
          bytes[i] = binary.charCodeAt(i);
        }
        return new TextDecoder('utf-8').decode(bytes);
      }
      return binary;
    }
  } catch {}

  // 3. Pure JS fallback
  try {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';
    let str = base64.replace(/=+$/, '');
    let output = '';
    for (
      let bc = 0, bs = 0, buffer: number, idx = 0;
      (buffer = str.charCodeAt(idx++));
      ~buffer && ((bs = bc % 4 ? bs * 64 + buffer : buffer), bc++ % 4)
        ? (output += String.fromCharCode(255 & (bs >> ((-2 * bc) & 6))))
        : 0
    ) {
      buffer = chars.indexOf(String.fromCharCode(buffer));
    }
    return output;
  } catch {
    return base64;
  }
}

/**
 * Encodes a UTF-8 string to a base64 string without depending on Node global Buffer.
 */
export function utf8ToBase64(str: string): string {
  if (!str) return '';

  // 1. Try global Buffer if available
  try {
    const Buf = (typeof global !== 'undefined' && (global as any).Buffer) || require('buffer').Buffer;
    if (Buf) {
      return Buf.from(str, 'utf-8').toString('base64');
    }
  } catch {}

  // 2. Try TextEncoder + btoa
  try {
    if (typeof btoa === 'function') {
      if (typeof TextEncoder !== 'undefined') {
        const bytes = new TextEncoder().encode(str);
        let binary = '';
        for (let i = 0; i < bytes.length; i++) {
          binary += String.fromCharCode(bytes[i]);
        }
        return btoa(binary);
      }
      return btoa(unescape(encodeURIComponent(str)));
    }
  } catch {}

  // 3. Pure JS fallback
  try {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';
    let output = '';
    for (
      let block = 0, charCode: number, idx = 0, map = chars;
      str.charAt(idx | 0) || ((map = '='), idx % 1);
      output += map.charAt(63 & (block >> (8 - (idx % 1) * 8)))
    ) {
      charCode = str.charCodeAt((idx += 3 / 4));
      block = (block << 8) | charCode;
    }
    return output;
  } catch {
    return str;
  }
}

/**
 * Safely connects to a BLE device, handling:
 * 1. Checking if the device is already connected in Android's Bluetooth stack (e.g. across app reloads)
 * 2. Post-scan settling delay (300ms) to avoid Android HCI 133 connection abort races
 * 3. Automatic 1-time retry with clean backoff if the initial connection drops
 */
export async function safeConnectToDevice(device: Device): Promise<Device> {
  const manager = getBleManager();

  // 1. Check if the device is already connected in the OS Bluetooth stack
  try {
    const isConnected = await manager.isDeviceConnected(device.id);
    if (isConnected) {
      console.log(`Device ${device.id} is already connected. Checking services…`);
      try {
        await device.discoverAllServicesAndCharacteristics();
        return device;
      } catch {
        // Cached connection failed discovery, clean up and re-establish
        await manager.cancelDeviceConnection(device.id).catch(() => {});
        await new Promise((r) => setTimeout(r, 400));
      }
    }
  } catch {}

  // 2. Delay 300ms after stopping scan to let Android Bluetooth controller stabilize
  await new Promise((r) => setTimeout(r, 300));

  // 3. Connect attempt with timeout and auto-retry
  const doConnect = async (): Promise<Device> => {
    const connected = await Promise.race([
      device.connect({ autoConnect: false }),
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error('Connection to smartwatch timed out')),
          CONNECTION_TIMEOUT_MS
        )
      ),
    ]);
    await connected.discoverAllServicesAndCharacteristics();
    // Negotiate higher MTU on Android for fast, reliable unfragmented characteristic writes
    if (Platform.OS === 'android') {
      try {
        noteMtu(await connected.requestMTU(512));
      } catch {}
    }
    return connected;
  };

  try {
    return await doConnect();
  } catch (firstErr: any) {
    console.warn(
      'First connection attempt dropped, cleaning up and retrying in 500ms:',
      firstErr?.message
    );
    try {
      await manager.cancelDeviceConnection(device.id).catch(() => {});
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
    return await doConnect();
  }
}

/**
 * Connects to the watch, discovers characteristics, and reads the pairing code.
 */
export async function connectAndReadPairingCode(device: Device): Promise<{
  connectedDevice: Device;
  pairingCode: string;
  deviceName: string;
  /** Permanent watch ID, or null for watch builds that don't expose it */
  watchUid: string | null;
}> {
  // Use robust safe connection with auto-retry and post-scan settling
  const connectedDevice = await safeConnectToDevice(device);

  // Read pairing code characteristic
  const codeChar = await connectedDevice.readCharacteristicForService(
    BLE_SERVICE_UUID,
    PAIRING_CODE_CHAR_UUID
  );

  let pairingCode = '849215';
  if (codeChar && codeChar.value) {
    pairingCode = base64ToUtf8(codeChar.value);
  }

  // Try reading device name characteristic if available
  let deviceName = device.name || 'Wear OS Smartwatch';
  try {
    const nameChar = await connectedDevice.readCharacteristicForService(
      BLE_SERVICE_UUID,
      DEVICE_NAME_CHAR_UUID
    );
    if (nameChar && nameChar.value) {
      deviceName = base64ToUtf8(nameChar.value);
    }
  } catch {
    // Non-critical, fallback to device.name
  }

  const readWatchUid = async (d: Device): Promise<string | null> => {
    try {
      const idChar = await d.readCharacteristicForService(BLE_SERVICE_UUID, WATCH_ID_CHAR_UUID);
      return idChar?.value ? base64ToUtf8(idChar.value).trim() || null : null;
    } catch {
      return null;
    }
  };

  let finalDevice = connectedDevice;
  let watchUid = await readWatchUid(connectedDevice);

  // Android caches a peripheral's service list. A phone that paired with this watch
  // before the ID characteristic existed won't see it until that cache is refreshed.
  if (!watchUid && Platform.OS === 'android') {
    try {
      await getBleManager().cancelDeviceConnection(connectedDevice.id).catch(() => {});
      await new Promise((r) => setTimeout(r, 400));
      const refreshed = await device.connect({ autoConnect: false, refreshGatt: 'OnConnected' });
      await refreshed.discoverAllServicesAndCharacteristics();
      try {
        noteMtu(await refreshed.requestMTU(512));
      } catch {}
      finalDevice = refreshed;
      watchUid = await readWatchUid(refreshed);
    } catch (refreshErr: any) {
      console.warn('GATT cache refresh failed:', refreshErr?.message);
    }
  }

  return {
    connectedDevice: finalDevice,
    pairingCode,
    deviceName,
    watchUid,
  };
}

/**
 * Finds the nearby watch showing `pairingCode` on its screen: scans briefly, then
 * connects to each SmartAthlete watch found and reads its code. Returns the connected
 * watch, or null if none matched.
 */
export async function findWatchByPairingCode(
  pairingCode: string,
  onStatus?: (msg: string) => void,
  scanMs: number = 8000
): Promise<(Awaited<ReturnType<typeof connectAndReadPairingCode>> & { deviceId: string }) | null> {
  const found: DiscoveredWearDevice[] = [];
  onStatus?.('Looking for your watch nearby…');
  await new Promise<void>((resolve) => {
    const stop = scanForWearDevices(
      (d) => {
        if (!found.some((f) => f.id === d.id)) found.push(d);
      },
      () => resolve()
    );
    setTimeout(() => {
      stop();
      resolve();
    }, scanMs);
  });

  for (const d of found) {
    onStatus?.(`Checking ${d.name}…`);
    try {
      const res = await connectAndReadPairingCode(d.rawDevice);
      if (res.pairingCode.trim() === pairingCode.trim()) {
        return { ...res, deviceId: d.id };
      }
      await disconnectBleDevice(d.id);
    } catch {
      await disconnectBleDevice(d.id).catch(() => {});
    }
  }
  return null;
}

/**
 * Writes "CONFIRMED" to the watch's PAIRING_CONFIRM characteristic.
 * The watch shows an Accept/Decline prompt to the watch user.
 */
// ─── Long commands ─────────────────────────────────────────────
// One Bluetooth write carries at most (MTU - 3) bytes: 509 at best, often less. A longer
// command was cut off without any error, so the watch got broken JSON and ignored it: the
// session start, the hand-over (the watch's Start screen) and the reconnect after a drop
// all failed for plans with several drills, worse once sets × reps were added (pilot
// 2026-11-30). Longer commands now go in numbered pieces the watch puts back together:
//   CK:<id>:<index>:<count>:<piece>

/** Packet size agreed on each connection (by device id). */
const negotiatedMtu = new Map<string, number>();

function noteMtu(device: Device | null | undefined) {
  if (device?.mtu) negotiatedMtu.set(device.id, device.mtu);
}

/** Bytes one write can carry on this connection. */
function writeLimit(device: Device): number {
  const mtu = negotiatedMtu.get(device.id) ?? device.mtu ?? 23;
  return Math.max(20, Math.min(509, mtu - 3));
}

const utf8Size = (ch: string): number => {
  const c = ch.codePointAt(0) ?? 0;
  return c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
};

/** Splits text into pieces of at most `maxBytes` UTF-8 bytes (never inside a character). */
function splitUtf8(text: string, maxBytes: number): string[] {
  const pieces: string[] = [];
  let piece = '';
  let size = 0;
  for (const ch of text) {
    const n = utf8Size(ch);
    if (size + n > maxBytes && piece) {
      pieces.push(piece);
      piece = '';
      size = 0;
    }
    piece += ch;
    size += n;
  }
  if (piece) pieces.push(piece);
  return pieces;
}

async function writeWithResponse(device: Device, payload: string): Promise<void> {
  const value = utf8ToBase64(payload);
  try {
    await device.writeCharacteristicWithResponseForService(BLE_SERVICE_UUID, PAIRING_CONFIRM_CHAR_UUID, value);
  } catch {
    // One retry: a busy link can reject a single write
    await new Promise((r) => setTimeout(r, 150));
    await device.writeCharacteristicWithResponseForService(BLE_SERVICE_UUID, PAIRING_CONFIRM_CHAR_UUID, value);
  }
}

/** Sends a command too long for one write as numbered pieces (each confirmed by the watch). */
async function writeInPieces(device: Device, payload: string): Promise<void> {
  const id = Math.random().toString(36).slice(2, 6);
  // Room left for the text after the longest header ("CK:abcd:999:999:")
  const room = Math.max(4, writeLimit(device) - 16);
  const pieces = splitUtf8(payload, room);
  for (let i = 0; i < pieces.length; i++) {
    try {
      await writeWithResponse(device, `CK:${id}:${i}:${pieces.length}:${pieces[i]}`);
    } catch (err: any) {
      throw new Error(`Failed to send command to watch (part ${i + 1} of ${pieces.length}): ${err?.message || 'write failed'}`);
    }
  }
}

/**
 * Writes a command string to the watch's PAIRING_CONFIRM characteristic.
 *
 * Uses writeCharacteristicWithoutResponseForService as the primary write path:
 * - PAIRING_CONFIRM_CHAR explicitly supports PROPERTY_WRITE_NO_RESPONSE.
 * - ATT_WRITE_CMD is sent directly over the BLE link-layer without waiting for
 *   an application-layer GATT ATT_WRITE_RSP from the Wear OS GATT server.
 * - This prevents write response timeouts (5s) and avoids RxAndroidBle queue
 *   rejection errors ("Operation was rejected").
 *
 * If write-without-response throws, falls back cleanly to write-with-response.
 */
async function writeCommandToConfirmCharacteristic(
  device: Device,
  payload: string
): Promise<void> {
  // Too long for one write: in pieces (see writeInPieces)
  let bytes = 0;
  for (const ch of payload) bytes += utf8Size(ch);
  if (bytes > writeLimit(device)) {
    await writeInPieces(device, payload);
    return;
  }
  const base64Value = utf8ToBase64(payload);

  try {
    await device.writeCharacteristicWithoutResponseForService(
      BLE_SERVICE_UUID,
      PAIRING_CONFIRM_CHAR_UUID,
      base64Value
    );
    return;
  } catch (noRespErr: any) {
    console.warn(
      'Write without response failed, attempting write with response:',
      noRespErr?.message
    );
  }

  // Fallback: write with response
  try {
    await device.writeCharacteristicWithResponseForService(
      BLE_SERVICE_UUID,
      PAIRING_CONFIRM_CHAR_UUID,
      base64Value
    );
  } catch (respErr: any) {
    console.error('Write with response failed:', respErr?.message);
    throw new Error(
      `Failed to send command to watch: ${respErr?.message || 'GATT write failed'}`
    );
  }
}

/**
 * Writes "CONFIRMED" to the watch's PAIRING_CONFIRM characteristic.
 * The watch shows an Accept/Decline prompt to the watch user.
 */
export async function confirmPairingWithWatch(
  device: Device,
  clientLabel: string = 'Athlete App',
  accountId?: string
): Promise<void> {
  const base = clientLabel ? `${PAIRING_CONFIRM_VALUE}:${clientLabel}` : PAIRING_CONFIRM_VALUE;
  // The watch remembers this account and refuses pairing requests from others while linked
  const payload = accountId ? `${base};acct=${accountId}` : base;
  await writeCommandToConfirmCharacteristic(device, payload);
}

/**
 * Subscribes to BLE notifications on the watch's PAIRING_RESPONSE characteristic
 * AND runs a concurrent polling read loop.
 * Waits for the watch user to Accept or Decline the pairing/unlinking request.
 *
 * Returns 'ACCEPTED' or 'DECLINED'.
 * Rejects if the watch does not respond within WATCH_RESPONSE_TIMEOUT_MS (60s).
 */
export function waitForWatchResponse(
  device: Device,
  timeoutMs: number = WATCH_RESPONSE_TIMEOUT_MS
): Promise<'ACCEPTED' | 'DECLINED' | 'IN_USE'> {
  return new Promise((resolve, reject) => {
    let subscription: { remove: () => void } | null = null;
    let pollInterval: ReturnType<typeof setInterval> | null = null;
    let pollStartTimeout: ReturnType<typeof setTimeout> | null = null;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let settled = false;

    const cleanup = () => {
      if (timeoutId) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
      if (pollStartTimeout) {
        clearTimeout(pollStartTimeout);
        pollStartTimeout = null;
      }
      if (pollInterval) {
        clearInterval(pollInterval);
        pollInterval = null;
      }
      if (subscription) {
        try {
          subscription.remove();
        } catch {}
        subscription = null;
      }
    };

    const handleResult = (val: string) => {
      if (settled) return;
      const clean = val.trim().toUpperCase();
      if (clean === PAIRING_ACCEPTED) {
        settled = true;
        cleanup();
        resolve('ACCEPTED');
      } else if (clean === PAIRING_DECLINED) {
        settled = true;
        cleanup();
        resolve('DECLINED');
      } else if (clean === PAIRING_IN_USE) {
        settled = true;
        cleanup();
        resolve('IN_USE');
      }
    };

    // 1. Overall Timeout (e.g. 60s)
    timeoutId = setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(new Error('Watch did not respond in time.'));
      }
    }, timeoutMs);

    // 2. BLE Notification listener (best-effort)
    try {
      subscription = device.monitorCharacteristicForService(
        BLE_SERVICE_UUID,
        PAIRING_RESPONSE_CHAR_UUID,
        (error, characteristic) => {
          if (settled) return;

          if (error) {
            console.warn('BLE notification warning (polling read active):', error.message);
            return;
          }

          if (characteristic?.value) {
            const val = base64ToUtf8(characteristic.value);
            handleResult(val);
          }
        }
      );
    } catch (subErr: any) {
      console.warn(
        'Could not start monitorCharacteristicForService, relying on polling:',
        subErr?.message
      );
    }

    // 3. Active GATT Polling Read (starts after 600ms so CCC notification registration completes first)
    pollStartTimeout = setTimeout(() => {
      if (settled) return;
      pollInterval = setInterval(async () => {
        if (settled) return;
        try {
          const char = await device.readCharacteristicForService(
            BLE_SERVICE_UUID,
            PAIRING_RESPONSE_CHAR_UUID
          );
          if (char?.value) {
            const val = base64ToUtf8(char.value);
            handleResult(val);
          }
        } catch {
          // Transient GATT read error (e.g. GATT busy), keep polling
        }
      }, 800);
    }, 600);
  });
}

/**
 * Writes an unlink request (e.g. "UNLINK: Athlete App" or "UNLINK") to the watch's
 * PAIRING_CONFIRM characteristic. The watch triggers onUnlinkRequestedListener and
 * prompts the watch user to Confirm or Cancel unlinking.
 */
export async function sendUnlinkRequestToWatch(
  device: Device,
  clientLabel: string = 'Athlete App'
): Promise<void> {
  const payload = clientLabel ? `${UNLINK_PREFIX} ${clientLabel}` : UNLINK_REQUEST_VALUE;
  await writeCommandToConfirmCharacteristic(device, payload);
}

/**
 * Connects to a watch for unlinking.
 * First checks permissions and Bluetooth state.
 * If watchNodeId is a valid BLE hardware address/UUID, tries direct connection.
 * If that fails or if watchNodeId is a manual code (e.g. 'WATCH-849215'),
 * performs a scan for the SmartAthlete GATT service and connects.
 */
/** A BLE address / UUID we can connect to directly (not a manual "WATCH-123456" code). */
function isDirectWatchId(watchNodeId?: string): boolean {
  return (
    !!watchNodeId &&
    !watchNodeId.startsWith('WATCH-') &&
    (watchNodeId.includes(':') || watchNodeId.includes('-'))
  );
}

/** Whether an open connection already exposes the watch's service (cached; no BLE traffic). */
async function hasWatchService(device: Device): Promise<boolean> {
  try {
    const svcs = await device.services();
    return svcs.some((s) => s.uuid.toLowerCase() === BLE_SERVICE_UUID.toLowerCase());
  } catch {
    return false; // services not discovered on this connection yet
  }
}

// One connection attempt at a time: a ping, a session start and the telemetry
// subscription's auto-reconnect can all ask at once, and two parallel connects to the same
// watch cancel each other (dropping whichever link was up).
let connectInFlight: { key: string; promise: Promise<Device> } | null = null;

export async function connectToWatchForUnlink(
  watchNodeId?: string,
  onStatusUpdate?: (status: string) => void
): Promise<Device> {
  return connectOneAtATime(watchNodeId, () => connectToWatchOnce(watchNodeId, onStatusUpdate));
}

async function connectOneAtATime(watchNodeId: string | undefined, connect: () => Promise<Device>): Promise<Device> {
  const key = watchNodeId ?? '';
  while (connectInFlight) {
    if (connectInFlight.key === key) return connectInFlight.promise;
    // Another watch id is being connected: let it finish first (it may leave this
    // watch connected, and the fast path below then returns it straight away)
    await connectInFlight.promise.catch(() => undefined);
  }
  const promise = connect();
  const entry = { key, promise };
  connectInFlight = entry;
  try {
    return await promise;
  } finally {
    if (connectInFlight === entry) connectInFlight = null;
  }
}

/**
 * Drops the current connection to the watch and opens a new one, re-reading its services
 * (Android's cached copy is cleared). For a link that looks connected but gets no answers:
 * when the watch app restarts, its Bluetooth service starts over while the phone can stay
 * on the old connection, and every ping then went unanswered (pilot 2026-11-29: "Reconnect
 * watch" kept pinging and never got the watch back). The session's telemetry subscription
 * sees the disconnect and resubscribes on the new connection by itself.
 */
export async function reconnectWatchFresh(
  watchNodeId?: string,
  onStatusUpdate?: (status: string) => void
): Promise<Device> {
  const manager = getBleManager();
  const id = isDirectWatchId(watchNodeId) ? watchNodeId! : activeTelemetryDevice?.id;
  return connectOneAtATime(watchNodeId, async () => {
    if (id) {
      onStatusUpdate?.('Reconnecting to the watch…');
      if (activeTelemetryDevice?.id.toLowerCase() === id.toLowerCase()) activeTelemetryDevice = null;
      await manager.cancelDeviceConnection(id).catch(() => {});
      await new Promise((r) => setTimeout(r, 600));
      try {
        const device = await Promise.race([
          manager.connectToDevice(id, Platform.OS === 'android' ? { refreshGatt: 'OnConnected' } : undefined),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Reconnection timeout')), 8000)),
        ]);
        await device.discoverAllServicesAndCharacteristics();
        if (Platform.OS === 'android') {
          try {
            noteMtu(await device.requestMTU(512));
          } catch {}
        }
        if (await hasWatchService(device)) {
          activeTelemetryDevice = device;
          return device;
        }
      } catch (err: any) {
        console.log('Fresh reconnect to the watch failed, scanning instead:', err?.message);
      }
    }
    // Not reachable by its address (or no address known): find it by scanning
    return connectToWatchOnce(watchNodeId, onStatusUpdate);
  });
}

async function connectToWatchOnce(
  watchNodeId?: string,
  onStatusUpdate?: (status: string) => void
): Promise<Device> {
  const manager = getBleManager();

  const hasPermissions = await requestBluetoothPermissions();
  if (!hasPermissions) {
    throw new Error('Bluetooth permissions were not granted.');
  }

  const isReady = await isBluetoothReady();
  if (!isReady) {
    throw new Error('Bluetooth is turned off. Please turn on Bluetooth.');
  }

  const isDirectId = isDirectWatchId(watchNodeId);

  // Already connected to this watch with its service discovered: use the link as it is.
  // Re-discovering or renegotiating the MTU on a link that is streaming can drop it.
  const current = activeTelemetryDevice;
  if (
    current &&
    (!isDirectId || current.id.toLowerCase() === watchNodeId!.toLowerCase()) &&
    (await manager.isDeviceConnected(current.id).catch(() => false)) &&
    (await hasWatchService(current))
  ) {
    return current;
  }

  if (isDirectId) {
    onStatusUpdate?.('Connecting to your watch directly…');
    try {
      const alreadyConnected = await manager.isDeviceConnected(watchNodeId!);
      let device: Device;
      if (alreadyConnected) {
        const knownDevices = await manager.devices([watchNodeId!]).catch(() => []);
        const known = knownDevices[0];
        if (known && (await hasWatchService(known))) {
          activeTelemetryDevice = known;
          return known;
        }
        device = known || (await manager.connectToDevice(watchNodeId!));
      } else {
        device = await Promise.race([
          manager.connectToDevice(watchNodeId!),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Direct connection timeout')), 4500)
          ),
        ]);
      }
      await device.discoverAllServicesAndCharacteristics();
      if (Platform.OS === 'android') {
        try {
          noteMtu(await device.requestMTU(512));
        } catch {}
      }

      const svcs = await device.services().catch(() => []);
      const hasSmartAthlete = svcs.some(
        (s) => s.uuid.toLowerCase() === BLE_SERVICE_UUID.toLowerCase()
      );
      if (hasSmartAthlete) {
        activeTelemetryDevice = device;
        return device;
      }
      console.log(`Direct device ${watchNodeId} does not provide SmartAthlete service. Reconnecting to invalidate stale GATT cache… Services:`, svcs.map((s) => s.uuid));
      // Cancel stale connection and re-attempt once to force Android to re-read GATT table
      await manager.cancelDeviceConnection(watchNodeId!).catch(() => {});
      await new Promise((r) => setTimeout(r, 400));
      try {
        const freshDevice = await Promise.race([
          manager.connectToDevice(watchNodeId!),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Direct reconnection timeout')), 4500)
          ),
        ]);
        await freshDevice.discoverAllServicesAndCharacteristics();
        if (Platform.OS === 'android') {
          try {
            noteMtu(await freshDevice.requestMTU(512));
          } catch {}
        }
        const freshSvcs = await freshDevice.services().catch(() => []);
        const freshHas = freshSvcs.some(
          (s) => s.uuid.toLowerCase() === BLE_SERVICE_UUID.toLowerCase()
        );
        if (freshHas) {
          activeTelemetryDevice = freshDevice;
          return freshDevice;
        }
        await manager.cancelDeviceConnection(watchNodeId!).catch(() => {});
      } catch (freshErr) {
        console.log('Direct reconnect attempt failed:', freshErr);
      }
    } catch (directErr) {
      console.log('Direct connection to cached ID failed, scanning for nearby SmartAthlete watch:', directErr);
    }
  }

  onStatusUpdate?.('Scanning for your watch nearby…');
  return new Promise<Device>((resolve, reject) => {
    let resolved = false;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timeoutId) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
      try {
        manager.stopDeviceScan();
      } catch {}
    };

    timeoutId = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        cleanup();
        reject(
          new Error(
            'Could not find your SmartLit watch nearby. Please ensure the watch screen is active and Bluetooth is enabled.'
          )
        );
      }
    }, 12_000);

    manager.startDeviceScan(
      null,
      { allowDuplicates: false },
      async (error, scannedDevice) => {
        if (resolved) return;

        if (error) {
          resolved = true;
          cleanup();
          reject(new Error(error.message || 'Error scanning for watch.'));
          return;
        }

        if (scannedDevice) {
          const targetLower = watchNodeId?.toLowerCase();
          const devIdLower = scannedDevice.id.toLowerCase();
          const devName = scannedDevice.name || scannedDevice.localName || '';
          const hasSvc = scannedDevice.serviceUUIDs?.some(
            (u) => u.toLowerCase() === BLE_SERVICE_UUID.toLowerCase()
          );
          const isDirectMatch = Boolean(targetLower && devIdLower === targetLower);
          const isNameMatch =
            devName === 'SmartAthlete Watch' || devName.toLowerCase().includes('smartathlete');

          if (!hasSvc && !isDirectMatch && !isNameMatch) {
            return;
          }

          resolved = true;
          cleanup();
          onStatusUpdate?.(`Found ${devName || 'SmartLit watch'}! Connecting…`);

          try {
            const connectedDevice = await Promise.race([
              scannedDevice.connect(),
              new Promise<never>((_, rejectConn) =>
                setTimeout(() => rejectConn(new Error('Connection to watch timed out.')), 8000)
              ),
            ]);
            await connectedDevice.discoverAllServicesAndCharacteristics();
            if (Platform.OS === 'android') {
              try {
                noteMtu(await connectedDevice.requestMTU(512));
              } catch {}
            }
            activeTelemetryDevice = connectedDevice;
            resolve(connectedDevice);
          } catch (connErr: any) {
            reject(new Error(connErr.message || 'Failed to connect to watch.'));
          }
        }
      }
    );
  });
}

export const connectToWatch = connectToWatchForUnlink;

/**
 * High-level orchestration for two-way unlinking:
 * 1. Connects to the watch.
 * 2. Prepares notification listener on PAIRING_RESPONSE_CHAR_UUID.
 * 3. Writes UNLINK command to PAIRING_CONFIRM_CHAR_UUID.
 * 4. Waits for the watch user's response ('ACCEPTED' or 'DECLINED').
 * 5. Disconnects cleanly in all cases.
 */
export async function requestUnlinkFromWatch(
  watchNodeId?: string,
  clientLabel: string = 'Athlete App',
  onStatusUpdate?: (status: string) => void
): Promise<'ACCEPTED' | 'DECLINED'> {
  let connectedDevice: Device | null = null;
  try {
    connectedDevice = await connectToWatchForUnlink(watchNodeId, onStatusUpdate);

    onStatusUpdate?.('Sending unlink request to watch…');
    await sendUnlinkRequestToWatch(connectedDevice, clientLabel);

    // Brief tick for BLE stack
    await new Promise((r) => setTimeout(r, 200));

    onStatusUpdate?.('Unlink request sent. Waiting for your confirmation on watch…');
    const result = await waitForWatchResponse(connectedDevice);
    // IN_USE only answers pairing requests; for an unlink it means "not done"
    return result === 'IN_USE' ? 'DECLINED' : result;
  } finally {
    if (connectedDevice) {
      await disconnectBleDevice(connectedDevice.id);
    }
  }
}

/**
 * Disconnects from the given device if connected.
 */
export async function disconnectBleDevice(deviceId: string): Promise<void> {
  const manager = getBleManager();
  try {
    const connected = await manager.isDeviceConnected(deviceId);
    if (connected) {
      await manager.cancelDeviceConnection(deviceId);
    }
  } catch (err) {
    console.warn('BLE disconnect warning:', err);
  }
}

export interface SessionStartData {
  /** Identifies this run; the watch echoes it in telemetry so stale packets can be dropped */
  sid?: string;
  title: string;
  drillCount: number;
  totalDurationMinutes: number;
  drills?: Array<{
    name: string;
    durationMinutes: number;
    category?: string;
    sensorProfile?: SensorProfile;
    /** Rest after this drill (s), as the coach set it */
    restSeconds?: number;
  }>;
  /** Shown on the watch: venue name, or "At Home" for at-home sessions */
  venueName?: string | null;
  locationType?: 'venue' | 'at_home';
  date?: string;
  startTime?: string;
}

/** The session the athlete checked in to, for the watch's home screen. */
export interface WatchSessionInfo {
  title: string;
  venueName?: string | null;
  locationType: 'venue' | 'at_home';
  date?: string;
  startTime?: string;
}

/**
 * Tells the watch which session the athlete checked in to (or, with null, that the
 * check-in was cancelled) so its home screen shows the real venue or "At Home".
 * Goes through the watch outbox: if the watch isn't connected right now it gets the
 * message as soon as it is (only the newest session info is kept).
 */
export async function sendSessionInfoToWatch(
  _watchNodeId: string | undefined,
  info: WatchSessionInfo | null
): Promise<void> {
  const payload = `SESSION_INFO:${info
    ? JSON.stringify({
        title: info.title,
        venue: info.locationType === 'at_home' ? null : info.venueName || null,
        locationType: info.locationType,
        date: info.date ?? null,
        startTime: info.startTime ?? null,
      })
    : '{}'}`;
  await queueForWatch('session_info', payload);
}

/**
 * Sends a START_SESSION signal with session details (title, drill count, total duration, drills)
 * to the connected Wear OS watch via BLE.
 * Keeps the connection alive for immediate live telemetry streaming.
 */
export async function sendStartSessionToWatch(
  watchNodeId?: string,
  sessionData?: SessionStartData,
  onStatusUpdate?: (status: string) => void,
  keepConnectionAlive: boolean = true
): Promise<Device | null> {
  let connectedDevice: Device | null = null;
  try {
    connectedDevice = await connectToWatchForUnlink(watchNodeId, onStatusUpdate);
    onStatusUpdate?.('Sending session details to watch…');

    const data = sessionData || {
      title: 'Training Session',
      drillCount: 0,
      totalDurationMinutes: 0,
      drills: [],
    };
    // Only the fields the watch reads, plus each drill's sensor profile so the
    // watch can switch sensors on its own when the athlete advances from the wrist.
    const payload = `START_SESSION:${JSON.stringify({
      sid: data.sid,
      title: data.title,
      venue: data.locationType === 'at_home' ? null : data.venueName ?? null,
      locationType: data.locationType,
      date: data.date,
      startTime: data.startTime,
      drillCount: data.drillCount,
      totalDurationMinutes: data.totalDurationMinutes,
      drills: (data.drills || []).map((d) => ({
        name: d.name,
        durationMinutes: d.durationMinutes,
        category: d.category,
        profile: resolveSensorProfile(d),
        // Rest after this drill (s), for the watch running the plan on its own
        rest: restAfterDrill(d),
        ...setFields(d),
      })),
    })}`;

    await writeCommandToConfirmCharacteristic(connectedDevice, payload);
    onStatusUpdate?.('Session started on watch!');

    if (keepConnectionAlive) {
      activeTelemetryDevice = connectedDevice;
      return connectedDevice;
    } else {
      await disconnectBleDevice(connectedDevice.id);
      return null;
    }
  } catch (err: any) {
    console.warn('Failed to send start session signal to watch:', err?.message);
    if (connectedDevice) {
      await disconnectBleDevice(connectedDevice.id).catch(() => {});
    }
    throw err;
  }
}

/**
 * Hands the session to the watch (after the face check and a successful ping): the athlete
 * starts it from the wrist when it is time, and the phone can stay on the bench. The watch
 * keeps it until it starts, the session's time is over, or it is taken off the wrist.
 */
export type ArmSessionData = SessionStartData & {
  wearer: { name: string; jersey?: string | null };
  /** Scheduled start / end (epoch ms; 0 = not known) */
  startsAt: number;
  endsAt: number;
};

/**
 * Hands the session to the watch through the outbox: delivered now if the watch is
 * connected, otherwise as soon as it connects. Replaces a hand-over not delivered yet.
 */
export function queueArmSessionForWatch(data: ArmSessionData): Promise<void> {
  return queueForWatch('arm', buildArmPayload(data));
}

/** Takes back a session handed to the watch (also replaces one still waiting to go out). */
export function sendDisarmToWatch(): Promise<void> {
  return queueForWatch('arm', 'DISARM');
}

function buildArmPayload(data: ArmSessionData): string {
  const clean = (v: string) => v.replace(/[|"\\]/g, '').trim();
  const payload = `ARM_SESSION:${JSON.stringify({
    sid: data.sid,
    title: data.title,
    venue: data.locationType === 'at_home' ? null : data.venueName ?? null,
    locationType: data.locationType,
    date: data.date,
    startTime: data.startTime,
    drillCount: data.drillCount,
    totalDurationMinutes: data.totalDurationMinutes,
    drills: (data.drills || []).map((d) => ({
      name: d.name,
      durationMinutes: d.durationMinutes,
      category: d.category,
      profile: resolveSensorProfile(d),
      rest: restAfterDrill(d),
      ...setFields(d),
    })),
    wearer: { name: clean(data.wearer.name).slice(0, 24) || 'Athlete', jersey: data.wearer.jersey ? clean(data.wearer.jersey).slice(0, 3) : '' },
    startsAt: Math.max(0, Math.round(data.startsAt)),
    endsAt: Math.max(0, Math.round(data.endsAt)),
  })}`;
  return payload;
}

/** Where the phone's running session is, for a watch rejoining it. */
export interface SessionRejoinPoint {
  secs: number;
  drill: number;
  drillSecs: number;
  paused: boolean;
  steps: number;
  meters: number;
  jumps: number;
  reps: number;
  load: number;
  accelerations: number;
}

/**
 * Puts a watch that fell out of the session (back on its ready screen while this phone
 * kept the session running) back into it. Same START_SESSION command as a normal start,
 * plus a "rejoin" block: the watch skips its countdown and carries on from the phone's
 * time, drill and totals instead of starting over. Goes through the command queue, so it
 * reaches the watch after anything already sent.
 */
export function sendRejoinSessionToWatch(
  watchNodeId: string | undefined,
  data: SessionStartData,
  at: SessionRejoinPoint
): Promise<void> {
  const payload = `START_SESSION:${JSON.stringify({
    sid: data.sid,
    title: data.title,
    drillCount: data.drillCount,
    totalDurationMinutes: data.totalDurationMinutes,
    drills: (data.drills || []).map((d) => ({
      name: d.name,
      durationMinutes: d.durationMinutes,
      category: d.category,
      profile: resolveSensorProfile(d),
      rest: restAfterDrill(d),
      ...setFields(d),
    })),
    rejoin: {
      secs: Math.max(0, Math.round(at.secs)),
      drill: Math.max(0, at.drill),
      drillSecs: Math.max(0, Math.round(at.drillSecs)),
      paused: at.paused,
      steps: Math.max(0, Math.round(at.steps)),
      meters: Math.max(0, Math.round(at.meters * 10) / 10),
      jumps: Math.max(0, Math.round(at.jumps)),
      reps: Math.max(0, Math.round(at.reps)),
      load: Math.max(0, Math.round(at.load * 10) / 10),
      acc: Math.max(0, Math.round(at.accelerations)),
    },
  })}`;
  return sendSessionControlCommand(payload, watchNodeId);
}

export interface WatchLiveTelemetry {
  /** Sets finished in the current drill on the watch (newer watch builds) */
  setsDone?: number;
  /** "Set done" taps on the watch in the current drill (sets it can't count) */
  setTaps?: number;
  /** The watch's heart-rate sensor is running (false: e.g. its permission not granted) */
  hrSensorOn?: boolean;
  secs: number;
  /** Time in the current drill (rests and pauses excluded); absent on older watch builds */
  drillSecs?: number;
  steps: number;
  meters: number;
  jumps: number;
  /** Reps counted by the watch (absent on older watch builds) */
  reps?: number;
  bpm: number;
  heartRate?: number;
  moving: boolean;
  paused: boolean;
  drill: number;
  /** True when the watch user pressed Complete/End Session */
  completed: boolean;
  /** With `completed`: 'completed' (plan finished) or 'ended_early' (End on the watch) */
  endReason?: 'completed' | 'ended_early';
  /** True when the watch is confirmed worn on wrist with skin contact */
  onBody?: boolean;
  /** Accelerometer PlayerLoad (AU) accumulated on the watch */
  load?: number;
  /** Current speed (km/h) from the watch's rolling step window */
  speed?: number;
  /** Current cadence (steps/min) */
  cadence?: number;
  /** Explosive starts the watch detected from its accelerometer this session */
  accBursts?: number;
  /** Speed over the last ~3 s (km/h): shows sprints quickly */
  burstSpeed?: number;
  /** Live wrist tilt (degrees): pitch = forearm up/down, roll = turn around the forearm */
  pitch?: number;
  roll?: number;
  /** Seconds in each wrist orientation this session: vertical, face up, face down, side */
  orientationSecs?: [number, number, number, number];
  /** Sensor profile the watch is currently running */
  profile?: SensorProfile;
  /** Session id echoed from START_SESSION (absent on older watch builds) */
  sid?: string;
  /** The watch locked itself: its wearer must be verified again on this phone */
  locked?: boolean;
  /** Why it locked: 'off_wrist' (taken off) or 'check' (older watch builds locked on checks) */
  lockWhy?: 'off_wrist' | 'check';
  /** Times the watch came off the wrist only briefly (too short to lock) this session */
  blips?: number;
  /** Times the heart rate changed in a way one person's heart doesn't (watch handed over?) */
  hrAnomalies?: number;
  /** Jump-like movements the watch didn't count (the heart rate didn't rise: arm swinging?) */
  jumpsRejected?: number;
  repsRejected?: number;
}

const optionalNumber = (v: unknown): number | undefined => {
  const n = Number(v);
  return v !== undefined && v !== null && !isNaN(n) ? n : undefined;
};

/** A drill the watch recorded while the phone was out of range. */
export interface WatchDrillRecord {
  finishedAt?: number;
  jumpsRejected?: number;
  repsRejected?: number;
  sid: string;
  index: number;
  name: string;
  startSecs: number;
  endSecs: number;
  steps: number;
  meters: number;
  jumps: number;
  reps: number;
  load: number;
  /** Explosive starts in this drill (absent on older watch builds) */
  accelerations?: number;
  avgHeartRate: number;
  maxHeartRate: number;
  /** The session ended (on the watch) with this drill */
  done: boolean;
  /** Session totals at the end, present when `done` */
  totals?: { steps: number; meters: number; jumps: number; reps: number; load: number; secs: number };
}

function parseDrillRecord(p: any): WatchDrillRecord | null {
  if (p?.t !== 'drill' || typeof p.sid !== 'string' || typeof p.i !== 'number') return null;
  const n = (v: unknown) => (typeof v === 'number' && !isNaN(v) ? v : 0);
  return {
    sid: p.sid,
    index: p.i,
    jumpsRejected: n(p.jrej),
    repsRejected: n(p.rrej),
    name: typeof p.n === 'string' ? p.n : `Drill ${p.i + 1}`,
    startSecs: n(p.s),
    endSecs: n(p.e),
    steps: n(p.st),
    meters: n(p.m),
    jumps: n(p.j),
    reps: n(p.r),
    load: n(p.l),
    accelerations: typeof p.ac === 'number' ? p.ac : undefined,
    avgHeartRate: n(p.ha),
    maxHeartRate: n(p.hm),
    done: p.done === true,
    finishedAt: n(p.finishedAt) || undefined,
    totals: p.tot
      ? { steps: n(p.tot.st), meters: n(p.tot.m), jumps: n(p.tot.j), reps: n(p.tot.r), load: n(p.tot.l), secs: n(p.tot.secs) }
      : undefined,
  };
}

const RECONNECT_DELAY_MS = 5000;
// A restored run can exist before the live screen mounts. Keep the background
// receiver listening until the live screen actually takes over the characteristic.
let liveReceiverActive = false;

/**
 * Subscribes to live sensor telemetry streaming from the Wear OS smartwatch.
 * Connects to the watch (or re-uses cached active connection), monitors
 * LIVE_TELEMETRY_CHAR_UUID notifications, and polls as a robust fallback.
 *
 * If the watch goes out of range the subscription keeps trying to reconnect, so live
 * data resumes by itself once the devices are near each other again. Drill records the
 * watch saved meanwhile arrive through `onDrillRecord`; each is acknowledged so the
 * watch can delete its copy.
 *
 * Returns an unsubscription callback that stops monitoring and cleanly disconnects.
 */
export function startLiveTelemetrySubscription(
  watchNodeId: string | undefined,
  onTelemetry: (data: WatchLiveTelemetry) => void,
  onStatusChange?: (status: string) => void,
  handlers?: {
    onConnectionChange?: (connected: boolean) => void;
    /** Watch status: drills still stored on it, and whether it is running a session */
    onWatchSyncStatus?: (status: { pending: number; active: boolean }) => void;
  }
): () => void {
  let isCancelled = false;
  let monitorSub: { remove: () => void } | null = null;
  let disconnectSub: { remove: () => void } | null = null;
  let pollInterval: ReturnType<typeof setInterval> | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let connecting = false;
  let device: Device | null = activeTelemetryDevice;
  liveReceiverActive = true;
  // The session takes over the telemetry characteristic from the persistent link
  stopLinkMonitor();

  const handleRawTelemetry = (rawStr: string) => {
    try {
      if (!rawStr || !rawStr.startsWith('{')) return;
      const parsed = JSON.parse(rawStr);

      // How many stored drills the watch still has to send
      if (parsed?.t === 'sync') {
        handlers?.onWatchSyncStatus?.({
          pending: Number(parsed.pend) || 0,
          active: parsed.active === true,
        });
        return;
      }

      // A drill the watch stored while out of range
      const record = parseDrillRecord(parsed);
      if (record) {
        // Both live and replayed drills require a durable save before acknowledgement.
        storeLateDrillRecord(record, (ack) => sendSessionControlCommand(ack, watchNodeId));
        return;
      }

      // Ensure the packet contains actual telemetry fields
      if (parsed.secs === undefined && parsed.steps === undefined) return;

      const bpmVal = Number(parsed.bpm ?? parsed.heartRate ?? 0);
      const onBody =
        parsed.onBody !== undefined
          ? Boolean(parsed.onBody)
          : (parsed.bpm !== undefined && Number(parsed.bpm) > 30) || bpmVal > 30;

      const telemetry: WatchLiveTelemetry = {
        secs: parsed.secs !== undefined ? Number(parsed.secs) : (undefined as any),
        drillSecs: typeof parsed.dsecs === 'number' && parsed.dsecs >= 0 ? parsed.dsecs : undefined,
        steps: Number(parsed.steps ?? 0),
        meters: Number(parsed.meters ?? 0),
        jumps: Number(parsed.jumps ?? 0),
        reps: optionalNumber(parsed.reps),
        bpm: bpmVal,
        heartRate: bpmVal,
        moving: Boolean(parsed.moving ?? false) && onBody,
        paused: Boolean(parsed.paused ?? false),
        drill: Number(parsed.drill ?? 0),
        completed: parsed.completed === true,
        endReason:
          parsed.why === 'ended_early' ? 'ended_early' : parsed.why === 'completed' ? 'completed' : undefined,
        onBody: onBody,
        load: optionalNumber(parsed.load),
        speed: optionalNumber(parsed.spd),
        cadence: optionalNumber(parsed.cad),
        accBursts: optionalNumber(parsed.acc),
        burstSpeed: optionalNumber(parsed.bspd),
        pitch: optionalNumber(parsed.pit),
        roll: optionalNumber(parsed.rol),
        orientationSecs:
          Array.isArray(parsed.ori) && parsed.ori.length === 4
            ? (parsed.ori.map((v: unknown) => Number(v) || 0) as [number, number, number, number])
            : undefined,
        profile: typeof parsed.prof === 'string' ? (parsed.prof as SensorProfile) : undefined,
        sid: typeof parsed.sid === 'string' && parsed.sid ? parsed.sid : undefined,
        locked: parsed.lock === true,
        lockWhy: parsed.lockWhy === 'off_wrist' || parsed.lockWhy === 'check' ? parsed.lockWhy : undefined,
        blips: optionalNumber(parsed.blip),
        hrAnomalies: optionalNumber(parsed.hrj),
        jumpsRejected: optionalNumber(parsed.jrej),
        repsRejected: optionalNumber(parsed.rrej),
        setsDone: typeof parsed.sd === 'number' && parsed.sd >= 0 ? parsed.sd : undefined,
        setTaps: typeof parsed.st === 'number' && parsed.st >= 0 ? parsed.st : undefined,
        hrSensorOn: typeof parsed.hro === 'boolean' ? parsed.hro : undefined,
      };
      onTelemetry(telemetry);
    } catch {
      // Ignore partial packet parse issues
    }
  };

  const teardownLink = () => {
    if (monitorSub) {
      try {
        monitorSub.remove();
      } catch {}
      monitorSub = null;
    }
    if (disconnectSub) {
      try {
        disconnectSub.remove();
      } catch {}
      disconnectSub = null;
    }
    if (pollInterval) {
      clearInterval(pollInterval);
      pollInterval = null;
    }
  };

  const scheduleReconnect = () => {
    if (isCancelled || reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connectAndSubscribe();
    }, RECONNECT_DELAY_MS);
  };

  const connectAndSubscribe = async () => {
    if (isCancelled || connecting) return;
    connecting = true;
    try {
      if (!device) {
        onStatusChange?.('Connecting to smartwatch sensors…');
        device = await connectToWatchForUnlink(watchNodeId, onStatusChange);
        activeTelemetryDevice = device;
      } else {
        const isConnected = await getBleManager().isDeviceConnected(device.id).catch(() => false);
        if (!isConnected) {
          onStatusChange?.('Reconnecting to smartwatch sensors…');
          device = await connectToWatchForUnlink(watchNodeId || device.id, onStatusChange);
          activeTelemetryDevice = device;
        }
      }

      if (isCancelled) {
        return;
      }

      const linked = device;
      teardownLink();
      onStatusChange?.('Subscribed to live watch sensors');
      handlers?.onConnectionChange?.(true);

      // Out of range / watch closed: drop this link and keep trying to come back
      disconnectSub = getBleManager().onDeviceDisconnected(linked.id, () => {
        if (isCancelled) return;
        teardownLink();
        if (activeTelemetryDevice?.id === linked.id) activeTelemetryDevice = null;
        device = null;
        onStatusChange?.('Watch out of range — reconnecting automatically');
        handlers?.onConnectionChange?.(false);
        scheduleReconnect();
      });

      let lastNotificationTime = 0;
      let lastResponse = Date.now();

      // 1. Subscribe to GATT notifications
      try {
        monitorSub = linked.monitorCharacteristicForService(
          BLE_SERVICE_UUID,
          LIVE_TELEMETRY_CHAR_UUID,
          (error, characteristic) => {
            if (isCancelled) return;
            if (error) {
              console.warn('Live telemetry notification error:', error.message);
              return;
            }
            if (characteristic?.value) {
              lastNotificationTime = Date.now();
              lastResponse = lastNotificationTime;
              const jsonStr = base64ToUtf8(characteristic.value);
              handleRawTelemetry(jsonStr);
            }
          }
        );
      } catch (subErr: any) {
        console.warn('Could not monitor telemetry characteristic:', subErr?.message);
      }

      // 2. Initial read + Polling fallback every 1500ms
      try {
        const initialChar = await linked.readCharacteristicForService(
          BLE_SERVICE_UUID,
          LIVE_TELEMETRY_CHAR_UUID
        );
        if (initialChar?.value) {
          handleRawTelemetry(base64ToUtf8(initialChar.value));
        }
      } catch {}

      pollInterval = setInterval(async () => {
        if (isCancelled || !device) return;
        // Polls can hang on a stale Android GATT connection without a disconnect event.
        if (Date.now() - lastResponse > 15000) {
          teardownLink();
          handlers?.onConnectionChange?.(false);
          const stale = device;
          device = null;
          if (activeTelemetryDevice === stale) activeTelemetryDevice = null;
          void disconnectBleDevice(stale.id);
          scheduleReconnect();
          return;
        }
        // If active notifications are arriving smoothly (< 2500ms), avoid redundant polling reads
        // to keep the BLE GATT channel dedicated to zero-latency push notifications
        if (Date.now() - lastNotificationTime < 2500) {
          return;
        }
        try {
          const char = await device.readCharacteristicForService(
            BLE_SERVICE_UUID,
            LIVE_TELEMETRY_CHAR_UUID
          );
          if (char?.value && !isCancelled && device === linked) {
            lastResponse = Date.now();
            handleRawTelemetry(base64ToUtf8(char.value));
          }
        } catch {
          // Best effort polling fallback
        }
      }, 1500);
    } catch (err: any) {
      console.warn('Watch not reachable, will retry:', err?.message);
      device = null;
      onStatusChange?.('Watch out of range — reconnecting automatically');
      handlers?.onConnectionChange?.(false);
      scheduleReconnect();
    } finally {
      connecting = false;
    }
  };

  connectAndSubscribe();

  return () => {
    isCancelled = true;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    teardownLink();
    liveReceiverActive = false;
    scheduleLinkTick(0);
    // Only disconnect if session is no longer active
    if (!trackingService.getState().isActive && device) {
      disconnectBleDevice(device.id);
      if (activeTelemetryDevice?.id === device.id) {
        activeTelemetryDevice = null;
      }
    }
  };
}

// Session commands are written one at a time so back-to-back commands
// (e.g. next workout + resume) reach the watch in order.
let commandQueue: Promise<void> = Promise.resolve();

/**
 * Sends a session command (PAUSE, RESUME, END, WORKOUT) to the active watch.
 */
export function sendSessionControlCommand(
  command: string,
  watchNodeId?: string
): Promise<void> {
  commandQueue = commandQueue.then(async () => {
    try {
      let device = activeTelemetryDevice;
      if (!device) {
        device = await connectToWatchForUnlink(watchNodeId);
        activeTelemetryDevice = device;
      }
      await writeCommandToConfirmCharacteristic(device, command);
    } catch (err: any) {
      console.warn(`Failed to send ${command} to watch:`, err?.message);
    }
  });
  return commandQueue;
}

// ─── Wearer verification ─────────────────────────────────────

/** Name and jersey shown on the watch during a session, so the coach can check whose it is. */
export function sendWearerIdentityToWatch(
  wearer: { name: string; jersey?: string | null },
  watchNodeId?: string
) {
  // Plain "WEARER=<jersey>|<name>": no ':' or '{', which older watch builds would read
  // as a session start. Strip those and other command characters from the name.
  const clean = (v: string) => v.replace(/[:{}[\]|"=;\\]/g, '').trim();
  const name = clean(wearer.name).slice(0, 24) || 'Athlete';
  const jersey = wearer.jersey ? clean(wearer.jersey).slice(0, 3) : '';
  return sendSessionControlCommand(`WEARER=${jersey}|${name}`, watchNodeId);
}

/** The athlete just verified on this phone, next to the watch: unlock it. */
export function sendWearerVerifiedToWatch(watchNodeId?: string) {
  return sendSessionControlCommand('VERIFY_OK', watchNodeId);
}

/** Identity check: the watch buzzes and counts down while the athlete confirms on this phone. */
export function sendWearerCheckToWatch(watchNodeId?: string) {
  return sendSessionControlCommand('VERIFY_REQ', watchNodeId);
}

/** The identity check's time ran out: the watch stops showing it (it never stopped counting). */
export function sendWearerCheckEndToWatch(watchNodeId?: string) {
  return sendSessionControlCommand('VERIFY_END', watchNodeId);
}

/** Taken off again: the watch shows that only the coach can unlock it now. */
export function sendAwaitingCoachToWatch(watchNodeId?: string) {
  return sendSessionControlCommand('VERIFY_COACH', watchNodeId);
}

/**
 * Signal strength (dBm) of the connected watch, or null when it isn't connected.
 * Around -60 means the phone is right next to the watch; below about -80 it is
 * several metres away or in a bag across the field.
 */
export async function readWatchSignalStrength(): Promise<number | null> {
  const device = activeTelemetryDevice;
  if (!device) return null;
  try {
    const connected = await getBleManager().isDeviceConnected(device.id);
    if (!connected) return null;
    const updated = await getBleManager().readRSSIForDevice(device.id);
    return typeof updated.rssi === 'number' ? updated.rssi : null;
  } catch {
    return null;
  }
}

export async function sendSessionPauseToWatch(watchNodeId?: string) {
  return sendSessionControlCommand(SESSION_PAUSE_CMD, watchNodeId);
}

/**
 * Pause for the rest between drills: "PAUSE_SESSION:REST:<secs>". Older watches only
 * look for PAUSE_SESSION and pause as before; newer ones show "Resting" and a countdown.
 */
export async function sendSessionRestToWatch(restSeconds: number, watchNodeId?: string) {
  return sendSessionControlCommand(`${SESSION_PAUSE_CMD}:REST:${Math.max(0, Math.round(restSeconds))}`, watchNodeId);
}

/**
 * A set is finished: the watch rests `restSeconds` (0 = no rest) and then counts the next
 * set from zero. `setsDone`: sets finished in this drill.
 */
export async function sendSetDoneToWatch(setsDone: number, restSeconds: number, watchNodeId?: string) {
  const rest = Math.max(0, Math.round(restSeconds));
  return sendSessionControlCommand(
    rest > 0 ? `${SESSION_PAUSE_CMD}:REST:${rest}:SET:${setsDone}` : `SET_DONE:${setsDone}`,
    watchNodeId
  );
}

/** Sets × reps for the watch: sets, reps per set, rest between sets. Empty without a plan. */
function setFields(d: { category?: string | null; sets?: number; reps?: number; restSeconds?: number }) {
  const plan = drillSetPlan(d);
  return plan ? { sets: plan.sets, reps: plan.reps, srest: restBetweenSets(d) } : {};
}

export async function sendSessionResumeToWatch(watchNodeId?: string) {
  return sendSessionControlCommand(SESSION_RESUME_CMD, watchNodeId);
}

export async function sendSessionEndToWatch(watchNodeId?: string) {
  return sendSessionControlCommand(SESSION_END_CMD, watchNodeId);
}

export async function sendSessionNextDrillToWatch(watchNodeId?: string) {
  return sendSessionControlCommand(SESSION_NEXT_DRILL_CMD, watchNodeId);
}

export async function sendSessionRegimeToWatch(
  category: string,
  targetMetrics?: string[],
  watchNodeId?: string
) {
  const metricsStr = targetMetrics && targetMetrics.length > 0 ? `:${targetMetrics.join(',')}` : '';
  const payload = `${SESSION_REGIME_PREFIX}${category}${metricsStr}`;
  return sendSessionControlCommand(payload, watchNodeId);
}

/**
 * Tells the watch which workout is running on the phone. The watch jumps to
 * drill `index` and switches to the sensors for the workout's profile.
 */
export async function sendActiveWorkoutToWatch(
  index: number,
  workout: { name?: string; category?: string; sensorProfile?: SensorProfile },
  targetMetrics: string[],
  watchNodeId?: string
) {
  const payload = `${SESSION_WORKOUT_PREFIX}${JSON.stringify({
    i: index,
    n: workout.name ?? '',
    c: workout.category ?? '',
    p: resolveSensorProfile(workout),
    m: targetMetrics,
  })}`;
  return sendSessionControlCommand(payload, watchNodeId);
}

// ─── Find & Ping Nearby Watch ──────────────────────────────────

export interface PingWatchResult {
  success: boolean;
  rttMs: number;
  rssi?: number;
  watchId: string;
  watchName: string;
}

/**
 * Pings the nearby watch over BLE:
 * 1. Reuses existing active connection or connects directly/via scan.
 * 2. Subscribes to PAIRING_RESPONSE_CHAR_UUID for PONG.
 * 3. Writes 'PING:<timestamp>' to PAIRING_CONFIRM_CHAR_UUID.
 * 4. Measures Round-Trip Time (RTT in ms) and reads device RSSI.
 * 5. Watch physically vibrates and displays a green confirmation on wrist.
 */
export async function pingWatch(
  watchNodeId?: string,
  onStatusUpdate?: (status: string) => void
): Promise<PingWatchResult> {
  let device = await getPingDevice(watchNodeId, onStatusUpdate);
  try {
    return await pingOnce(device, onStatusUpdate);
  } catch (firstErr: any) {
    console.warn('Ping attempt failed, trying again:', firstErr?.message);
    // A busy watch can miss one ping: try once more on the same link while it is up
    const stillConnected = await getBleManager().isDeviceConnected(device.id).catch(() => false);
    if (stillConnected) {
      onStatusUpdate?.('No answer yet, pinging again…');
      try {
        return await pingOnce(device, onStatusUpdate, SECOND_PING_TIMEOUT_MS);
      } catch (secondErr: any) {
        console.warn('No answer on this link either, reconnecting:', secondErr?.message);
      }
    }
    // Gone, or connected but not answering (watch app restarted): a new connection
    device = await reconnectWatchFresh(watchNodeId || device.id, onStatusUpdate);
    onStatusUpdate?.('Reconnected, pinging the watch…');
    return await pingOnce(device, onStatusUpdate);
  }
}

/** Second ping on the same link: shorter, since a fresh connection comes next. */
const SECOND_PING_TIMEOUT_MS = 4000;

/**
 * The connection to ping over. A live link (session telemetry or the persistent watch link)
 * is used exactly as it is: re-discovering services or renegotiating the MTU on a link
 * that is streaming could drop it, which is what used to disconnect the watch on a ping.
 */
async function getPingDevice(
  watchNodeId: string | undefined,
  onStatusUpdate?: (status: string) => void
): Promise<Device> {
  const current = activeTelemetryDevice;
  // Asked for a specific watch (e.g. one just found by a scan) that isn't the linked one
  const wantsOther =
    !!current && isDirectWatchId(watchNodeId) && current.id.toLowerCase() !== watchNodeId!.toLowerCase();
  if (current && !wantsOther && (await getBleManager().isDeviceConnected(current.id).catch(() => false))) {
    return current;
  }
  onStatusUpdate?.('Connecting to watch for ping test…');
  const device = await connectToWatchForUnlink(watchNodeId, onStatusUpdate);
  activeTelemetryDevice = device;
  return device;
}

/** One PING → PONG exchange on an open connection. */
function pingOnce(
  device: Device,
  onStatusUpdate?: (status: string) => void,
  timeoutMs: number = PING_TIMEOUT_MS
): Promise<PingWatchResult> {
  onStatusUpdate?.('Sending ping signal to watch…');

  const sUuid = BLE_SERVICE_UUID.toLowerCase();
  const respUuid = PAIRING_RESPONSE_CHAR_UUID.toLowerCase();
  const confirmUuid = PAIRING_CONFIRM_CHAR_UUID.toLowerCase();

  return new Promise<PingWatchResult>((resolve, reject) => {
    let resolved = false;
    let monitorSub: any = null;
    let pollInterval: ReturnType<typeof setInterval> | null = null;
    const sendTime = Date.now();

    const cleanup = () => {
      if (monitorSub) {
        try {
          monitorSub.remove();
        } catch {}
        monitorSub = null;
      }
      if (pollInterval) {
        clearInterval(pollInterval);
        pollInterval = null;
      }
    };

    // The watch echoes the token ("PONG:<sendTime>"), which proves this ping got through.
    // A value read by polling may be left over from an earlier exchange, so a bare answer
    // (older watch builds) only counts when it arrives as a fresh notification.
    const expectedPong = `${PONG_RESP}:${sendTime}`;
    const handlePong = async (valBase64: string, fresh: boolean) => {
      if (resolved) return;
      const raw = base64ToUtf8(valBase64).trim().toUpperCase();
      const answered =
        raw === expectedPong ||
        (fresh && (raw === PONG_RESP || raw.startsWith('ACCEPTED') || raw.startsWith('CONFIRM')));
      if (answered) {
        resolved = true;
        clearTimeout(timeoutId);
        cleanup();

        const rttMs = Date.now() - sendTime;
        let rssi: number | undefined = undefined;
        try {
          const refreshed = await device.readRSSI();
          rssi = refreshed.rssi ?? undefined;
        } catch {}

        onStatusUpdate?.(`Ping confirmed in ${rttMs}ms!`);
        resolve({
          success: true,
          rttMs,
          rssi,
          watchId: device.id,
          watchName: device.name || 'SmartLit Watch',
        });
      }
    };

    const timeoutId = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        cleanup();
        reject(
          new Error('Watch ping timed out. Ensure the watch is awake and nearby.')
        );
      }
    }, timeoutMs);

    // 1. Subscribe to response characteristic for PONG notifications
    try {
      monitorSub = device.monitorCharacteristicForService(
        sUuid,
        respUuid,
        async (error, char) => {
          if (resolved) return;
          if (error) {
            console.warn('Ping monitor error:', error.message);
            return;
          }

          if (char?.value) {
            handlePong(char.value, true);
          }
        }
      );
    } catch (subErr: any) {
      console.warn('Could not monitor watch responses, relying on active polling:', subErr?.message);
    }

    // 2. Polling fallback, in case the watch's notification gets dropped (its GATT server
    // sends one notification at a time, and telemetry goes out every second). One read at
    // a time, so reads don't pile up in the BLE queue ahead of the session's traffic.
    let reading = false;
    pollInterval = setInterval(async () => {
      if (resolved || reading) return;
      reading = true;
      try {
        const char = await device.readCharacteristicForService(sUuid, respUuid);
        if (char?.value) {
          handlePong(char.value, false);
        }
      } catch {
      } finally {
        reading = false;
      }
    }, 600);

    // 3. Write PING to PAIRING_CONFIRM_CHAR_UUID
    const pingPayload = `${PING_CMD}:${sendTime}`;
    const base64Payload = utf8ToBase64(pingPayload);

    const failNow = (err: any) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timeoutId);
      cleanup();
      reject(new Error(`Could not send the ping to the watch: ${err?.message || 'write failed'}`));
    };

    device
      .writeCharacteristicWithResponseForService(sUuid, confirmUuid, base64Payload)
      .catch(() => {
        if (resolved) return;
        // Fallback to writeWithoutResponse; if that fails too the ping never left the phone
        device
          .writeCharacteristicWithoutResponseForService(sUuid, confirmUuid, base64Payload)
          .catch(failNow);
      });
  });
}

/**
 * Scans for any SmartAthlete watch advertising nearby and returns the discovered device.
 */
export async function findNearbyWatch(
  onStatusUpdate?: (msg: string) => void
): Promise<DiscoveredWearDevice | null> {
  const hasPermissions = await requestBluetoothPermissions();
  if (!hasPermissions) {
    throw new Error('Bluetooth permissions were not granted.');
  }
  const isReady = await isBluetoothReady();
  if (!isReady) {
    throw new Error('Bluetooth is off. Please turn on Bluetooth.');
  }

  onStatusUpdate?.('Scanning for nearby SmartLit watch…');
  const manager = getBleManager();

  return new Promise<DiscoveredWearDevice | null>((resolve) => {
    let finished = false;
    const timer = setTimeout(() => {
      if (!finished) {
        finished = true;
        try {
          manager.stopDeviceScan();
        } catch {}
        resolve(null);
      }
    }, 8000);

    manager.startDeviceScan(null, { allowDuplicates: false }, (error, device) => {
      if (finished) return;
      if (device) {
        const devName = device.name || device.localName || '';
        const hasSvc = device.serviceUUIDs?.some(
          (u) => u.toLowerCase() === BLE_SERVICE_UUID.toLowerCase()
        );
        const isMatch =
          hasSvc ||
          devName === 'SmartAthlete Watch' ||
          devName.toLowerCase().includes('smartathlete');

        if (!isMatch) return;

        finished = true;
        clearTimeout(timer);
        try {
          manager.stopDeviceScan();
        } catch {}
        resolve({
          id: device.id,
          name: devName || 'SmartLit Watch',
          rssi: device.rssi,
          rawDevice: device,
        });
      }
    });
  });
}



// ─── Persistent watch link ─────────────────────────────────────
// While an athlete is signed in and the app is open, the phone stays connected to their
// watch and reconnects by itself (out of range, watch app restarted). Messages such as
// the checked-in venue go through an outbox that is delivered whenever the watch is
// connected — even if that's later, or after the app restarts. During a session the live
// telemetry subscription owns the connection and this link just reports it.

export type WatchLinkStatus = 'idle' | 'connecting' | 'connected' | 'disconnected';

const WATCH_OUTBOX_KEY = '@smartathlete_watch_outbox_v1';
// Retry soon and keep retrying often: the phone and watch should be connected by the time
// the athlete is next to the watch, with no ping needed (pilot 2026-11-28). Was 8 s rising
// to 60 s, so walking up to the watch could take a minute to connect.
const LINK_RETRY_MIN_MS = 3_000;
const LINK_RETRY_MAX_MS = 15_000;

let linkNodeId: string | undefined;
let linkEnabled = false;
let linkStatus: WatchLinkStatus = 'idle';
let linkTimer: ReturnType<typeof setTimeout> | null = null;
let linkBusy = false;
let linkFailures = 0;
let linkDisconnectSub: { remove: () => void } | null = null;
const linkListeners = new Set<(s: WatchLinkStatus) => void>();

function setLinkStatus(s: WatchLinkStatus) {
  if (s === linkStatus) return;
  linkStatus = s;
  linkListeners.forEach((l) => l(s));
}

export function getWatchLinkStatus(): WatchLinkStatus {
  return linkStatus;
}

export function subscribeWatchLink(listener: (s: WatchLinkStatus) => void): () => void {
  linkListeners.add(listener);
  listener(linkStatus);
  return () => {
    linkListeners.delete(listener);
  };
}

async function readOutbox(): Promise<Record<string, string>> {
  try {
    const raw = await AsyncStorage.getItem(WATCH_OUTBOX_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

async function writeOutbox(box: Record<string, string>): Promise<void> {
  try {
    await AsyncStorage.setItem(WATCH_OUTBOX_KEY, JSON.stringify(box));
  } catch {}
}

/** Writes queued messages to the connected watch; each is removed once written. */
async function flushWatchOutbox(): Promise<void> {
  const device = activeTelemetryDevice;
  if (!device) return;
  const box = await readOutbox();
  for (const [key, payload] of Object.entries(box)) {
    try {
      await writeCommandToConfirmCharacteristic(device, payload);
      if (key === 'arm') noteArmPayloadDelivered(payload);
      const latest = await readOutbox();
      if (latest[key] === payload) {
        delete latest[key];
        await writeOutbox(latest);
      }
    } catch {
      return; // connection dropped: the rest waits for the next connection
    }
  }
}

/** A hand-over just reached the watch: the phone's copy waits for the watch's status from now. */
function noteArmPayloadDelivered(payload: string) {
  if (!payload.startsWith('ARM_SESSION:')) return;
  try {
    const sid = JSON.parse(payload.slice('ARM_SESSION:'.length))?.sid;
    if (typeof sid === 'string') trackingService.noteArmDelivered(sid);
  } catch {}
}

/**
 * The watch's status names the session it holds to start from the wrist. Never acted on
 * while a hand-over still waits in the outbox (the watch can't hold it yet). When the phone
 * drops its copy, the outbox is cleared too: a hand-over the phone no longer follows must
 * never reach the watch afterwards (QA 2026-12-03: started on the watch, phone never did).
 */
async function onWatchArmedStatus(armedSid: string | null): Promise<void> {
  const box = await readOutbox();
  if (box.arm?.startsWith('ARM_SESSION:')) return;
  const dropped = await trackingService.noteWatchArmed(armedSid);
  if (dropped) await sendDisarmToWatch().catch(() => undefined);
}

/**
 * Queues a message for the watch; the newest message per `key` wins. Delivered right away
 * when connected, otherwise as soon as the watch connects.
 */
export async function queueForWatch(key: string, payload: string): Promise<void> {
  const box = await readOutbox();
  box[key] = payload;
  await writeOutbox(box);
  if (activeTelemetryDevice) {
    const connected = await getBleManager().isDeviceConnected(activeTelemetryDevice.id).catch(() => false);
    if (connected) await flushWatchOutbox();
  }
}

function watchForDisconnect(device: Device) {
  linkDisconnectSub?.remove();
  linkDisconnectSub = getBleManager().onDeviceDisconnected(device.id, () => {
    if (activeTelemetryDevice?.id === device.id) activeTelemetryDevice = null;
    stopLinkMonitor();
    setLinkStatus('disconnected');
    linkFailures = 0;
    scheduleLinkTick(LINK_RETRY_MIN_MS);
  });
}

/** The watch answers a read on this connection (within a few seconds). */
async function watchAnswers(device: Device): Promise<boolean> {
  try {
    await Promise.race([
      device.readCharacteristicForService(BLE_SERVICE_UUID, LIVE_TELEMETRY_CHAR_UUID),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('no answer')), 4000)),
    ]);
    return true;
  } catch {
    return false;
  }
}

function scheduleLinkTick(delay: number) {
  if (!linkEnabled) return;
  if (linkTimer) clearTimeout(linkTimer);
  linkTimer = setTimeout(() => {
    linkTimer = null;
    linkTick();
  }, delay);
}

async function linkTick() {
  if (!linkEnabled || linkBusy) return;
  linkBusy = true;
  try {
    // Already connected (by this link or by a session)?
    const current = activeTelemetryDevice;
    if (current && (await getBleManager().isDeviceConnected(current.id).catch(() => false))) {
      // Connected on paper only? After the watch app restarts the phone can stay on the old
      // connection, where nothing reaches the watch any more (hand-over and Start were lost,
      // pilot 2026-11-30). A read the watch must answer tells; no answer = connect afresh.
      if (!liveReceiverActive && !(await watchAnswers(current))) {
        console.warn('[watch link] Connected but the watch does not answer: reconnecting');
        setLinkStatus('connecting');
        const fresh = await reconnectWatchFresh(linkNodeId ?? current.id);
        if (!linkEnabled) return;
        activeTelemetryDevice = fresh;
        linkFailures = 0;
        setLinkStatus('connected');
        watchForDisconnect(fresh);
        monitorLinkMessages(fresh);
        await flushWatchOutbox();
        scheduleLinkTick(LINK_RETRY_MAX_MS);
        return;
      }
      linkFailures = 0;
      setLinkStatus('connected');
      watchForDisconnect(current);
      monitorLinkMessages(current);
      await flushWatchOutbox();
      scheduleLinkTick(LINK_RETRY_MAX_MS); // periodic health check
      return;
    }
    // During a session the telemetry subscription reconnects on its own
    if (liveReceiverActive) {
      setLinkStatus('disconnected');
      scheduleLinkTick(LINK_RETRY_MIN_MS);
      return;
    }
    setLinkStatus('connecting');
    const device = await connectToWatchForUnlink(linkNodeId);
    if (!linkEnabled) return;
    activeTelemetryDevice = device;
    linkFailures = 0;
    setLinkStatus('connected');
    watchForDisconnect(device);
    monitorLinkMessages(device);
    await flushWatchOutbox();
    scheduleLinkTick(LINK_RETRY_MAX_MS);
  } catch {
    setLinkStatus('disconnected');
    // Watch away: retry soon, then less often to spare the battery
    linkFailures += 1;
    scheduleLinkTick(Math.min(LINK_RETRY_MAX_MS, LINK_RETRY_MIN_MS * 2 ** (linkFailures - 1)));
  } finally {
    linkBusy = false;
  }
}

/** Keep the phone connected to this watch (call when the app is in the foreground). */
export function startWatchLink(watchNodeId: string | undefined) {
  linkNodeId = watchNodeId;
  linkEnabled = true;
  linkFailures = 0;
  scheduleLinkTick(0);
}

/** Stop reconnecting (app in the background, signed out, or watch unlinked). */
export function stopWatchLink() {
  linkEnabled = false;
  stopLinkMonitor();
  if (linkTimer) {
    clearTimeout(linkTimer);
    linkTimer = null;
  }
  setLinkStatus('idle');
}

// ─── Unlink started on the watch ───────────────────────────────
// The watch's own Unlink button asks the phone ("unlink_request"), or — when it unlinked
// while the phone was away — tells it afterwards ("unlinked"). Both arrive as messages on
// the telemetry characteristic, which the persistent link listens to outside sessions.

export type WatchUnlinkEvent = { type: 'request'; name?: string } | { type: 'unlinked' };

const unlinkListeners = new Set<(e: WatchUnlinkEvent) => void>();
let linkMonitorSub: { remove: () => void } | null = null;
let lastUnlinkEventAt = 0;

export function subscribeWatchUnlinkEvents(listener: (e: WatchUnlinkEvent) => void): () => void {
  unlinkListeners.add(listener);
  return () => {
    unlinkListeners.delete(listener);
  };
}

/**
 * A stored watch drill that isn't part of a running session: added to the saved session it
 * belongs to, then acknowledged so the watch can delete its copy. The watch re-sends every
 * couple of seconds until then, so a record already being handled is skipped.
 */
const lateRecordsInFlight = new Set<string>();
// Late drills update the same history array. Serialize read/merge/write so a
// second notification cannot overwrite an earlier drill during a slow save.
let watchRecordWrites = Promise.resolve();
function storeLateDrillRecord(record: WatchDrillRecord, ack: (cmd: string) => unknown) {
  const key = `${record.sid}:${record.index}`;
  if (lateRecordsInFlight.has(key)) return;
  lateRecordsInFlight.add(key);
  watchRecordWrites = watchRecordWrites.then(async () => {
    try {
      if (await trackingService.applyLateWatchDrillRecord(record)) {
        await ack(`DRILL_ACK:${record.sid}:${record.index}`);
      }
    } catch (error) {
      console.warn('[watchLink] Drill sync will retry:', error);
    } finally {
      lateRecordsInFlight.delete(key);
    }
  });
}

function stopLinkMonitor() {
  try {
    linkMonitorSub?.remove();
  } catch {}
  linkMonitorSub = null;
}

/** Listen for watch messages while connected outside a session. */
function monitorLinkMessages(device: Device) {
  // During a session the telemetry subscription owns this characteristic
  if (liveReceiverActive) {
    stopLinkMonitor();
    return;
  }
  if (linkMonitorSub) return;
  try {
    linkMonitorSub = device.monitorCharacteristicForService(
      BLE_SERVICE_UUID,
      LIVE_TELEMETRY_CHAR_UUID,
      (error, characteristic) => {
        if (error) {
          stopLinkMonitor();
          scheduleLinkTick(LINK_RETRY_MIN_MS);
          return;
        }
        if (!characteristic?.value) return;
        try {
          const p = JSON.parse(base64ToUtf8(characteristic.value));
          // The watch runs a session the athlete started from the wrist (handed over from this
          // phone): start the phone's side and show it. Telemetry packets carry the run id too.
          const runningSid =
            p?.t === 'sync' ? (p.active === true && typeof p.sid === 'string' ? p.sid : null)
            : !p?.t && typeof p?.sid === 'string' && p.completed !== true ? p.sid
            : null;
          if (runningSid && trackingService.peekArmedRun()?.sid === runningSid) {
            followWatchStartedRun(runningSid);
            return;
          }
          // The watch says it's still running a session the phone has already ended
          if (p?.t === 'sync' && p.active === true) {
            endOrphanedWatchSession(typeof p.sid === 'string' ? p.sid : null).catch(() => undefined);
            return;
          }
          // Which session the watch holds to start from the wrist (newer watch builds)
          if (p?.t === 'sync' && 'armed' in p) {
            onWatchArmedStatus(typeof p.armed === 'string' ? p.armed : null).catch(() => undefined);
          }
          // Drills the watch recorded while out of range, sent now that the phone is near
          // again (outside a session nothing listened for them, so they never synced)
          const record = parseDrillRecord(p);
          if (record) {
            storeLateDrillRecord(record, (cmd) => writeToLinkedWatch(cmd));
            return;
          }
          // The watch repeats some messages; one prompt at a time is enough
          if ((p?.t === 'unlink_request' || p?.t === 'unlinked') && Date.now() - lastUnlinkEventAt > 15_000) {
            lastUnlinkEventAt = Date.now();
            const event: WatchUnlinkEvent =
              p.t === 'unlink_request' ? { type: 'request', name: p.name } : { type: 'unlinked' };
            unlinkListeners.forEach((l) => l(event));
          }
        } catch {}
      }
    );
  } catch {
    linkMonitorSub = null;
  }
}

/** Starts the phone's side of a run the athlete started on the watch, and opens it. */
let followingSid: string | null = null;
function followWatchStartedRun(sid: string) {
  if (followingSid === sid) return;
  followingSid = sid;
  trackingService
    .startFromWatch(sid)
    .then((started) => {
      if (!started) return;
      console.log('[watchLink] Session started on the watch -> following it');
      try {
        router.push('/athlete/live-tracking' as any);
      } catch {}
    })
    .catch(() => undefined)
    .finally(() => {
      followingSid = null;
    });
}

/**
 * The watch is still in a session but the phone isn't: the phone's END never arrived
 * (watch out of range, or taken off and left behind when the session ended). Without this
 * the watch would sit on that session, e.g. on its "watch was taken off" lock screen,
 * forever. Only after the phone restored any saved run, so a live session is never ended.
 */
let lastOrphanEndAt = 0;
async function endOrphanedWatchSession(watchSid: string | null): Promise<void> {
  if (Date.now() - lastOrphanEndAt < 5_000) return;
  lastOrphanEndAt = Date.now();
  await trackingService.restored;
  if (trackingService.getState().isActive) return;
  // The session handed to the watch: it is meant to run (the run id check above starts it
  // once the saved hand-over is loaded). A run the phone doesn't hold, e.g. an older
  // hand-over, is ended: the phone would never follow it (the two must agree).
  const armed = await trackingService.getArmedRun();
  if (armed && (!watchSid || armed.sid === watchSid)) return;
  console.log('[watchLink] Watch still in an ended session -> sending END');
  await writeToLinkedWatch(SESSION_END_CMD);
}

async function writeToLinkedWatch(payload: string): Promise<boolean> {
  const device = activeTelemetryDevice;
  if (!device) return false;
  try {
    await writeCommandToConfirmCharacteristic(device, payload);
    return true;
  } catch {
    return false;
  }
}

/** Answer the watch's unlink request (from its own Unlink button). */
export function replyToWatchUnlink(confirmed: boolean): Promise<boolean> {
  return writeToLinkedWatch(confirmed ? 'UNLINK_CONFIRMED' : 'UNLINK_DECLINED');
}

/** Tell the watch the phone handled its "unlinked while you were away" notice. */
export function ackWatchUnlinkNotice(): Promise<boolean> {
  return writeToLinkedWatch('UNLINK_NOTICE_ACK');
}
