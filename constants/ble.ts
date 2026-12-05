/**
 * SmartAthlete BLE Constants
 *
 * Shared Bluetooth Low Energy UUIDs and configuration.
 * Both the React Native Mobile App and the Android Wear OS app
 * use these exact UUIDs for GATT service discovery and pairing.
 */

// ─── Custom BLE Service UUID ────────────────────────────────────
// The Wear OS app advertises this GATT service so the phone can discover it.
export const BLE_SERVICE_UUID = '0000FFAA-0000-1000-8000-00805F9B34FB';

// ─── BLE Characteristic UUIDs ───────────────────────────────────
// Readable characteristic: UTF-8 device name (e.g. "SmartAthlete Watch")
export const DEVICE_NAME_CHAR_UUID = '0000FFB1-0000-1000-8000-00805F9B34FB';

// Readable characteristic: UTF-8 6-digit pairing code (e.g. "849215")
export const PAIRING_CODE_CHAR_UUID = '0000FFB2-0000-1000-8000-00805F9B34FB';

// Writable characteristic: UTF-8 confirmation ("CONFIRMED")
// Written by the phone after the athlete confirms pairing.
export const PAIRING_CONFIRM_CHAR_UUID = '0000FFB3-0000-1000-8000-00805F9B34FB';

// Notify characteristic: UTF-8 response ("ACCEPTED" / "DECLINED")
// The watch sends this back after the watch user accepts or declines the link.
export const PAIRING_RESPONSE_CHAR_UUID = '0000FFB4-0000-1000-8000-00805F9B34FB';

// Read + Notify characteristic: JSON live telemetry packet from watch
// e.g. {"secs": 15, "steps": 24, "meters": 18.7, "jumps": 1, "reps": 0, "bpm": 128, "moving": true, "paused": false, "drill": 0,
//       "load": 3.4, "spd": 11.2, "cad": 164, "prof": "run", "onBody": true}
export const LIVE_TELEMETRY_CHAR_UUID = '0000FFB5-0000-1000-8000-00805F9B34FB';

// Readable characteristic: the watch's permanent ID (its BLE address can rotate)
export const WATCH_ID_CHAR_UUID = '0000FFB6-0000-1000-8000-00805F9B34FB';

// Read + Write characteristic, DEBUG watch builds only: the watch's test recordings
// (lib/watchDiagnostics.ts; Watch DiagnosticExport). Absent from release watch builds.
export const DIAG_CHAR_UUID = '0000FFB7-0000-1000-8000-00805F9B34FB';

// ─── Configuration Constants ───────────────────────────────────
export const SCAN_TIMEOUT_MS = 15_000;
export const CONNECTION_TIMEOUT_MS = 10_000;
export const PAIRING_CONFIRM_VALUE = 'CONFIRMED';
export const PAIRING_ACCEPTED = 'ACCEPTED';
export const PAIRING_DECLINED = 'DECLINED';
/** Sent by a watch that is already linked to a different account */
export const PAIRING_IN_USE = 'IN_USE';
export const WATCH_RESPONSE_TIMEOUT_MS = 60_000;
export const UNLINK_REQUEST_VALUE = 'UNLINK';
export const UNLINK_PREFIX = 'UNLINK:';

// ─── Session Control Commands ─────────────────────────────────
export const SESSION_PAUSE_CMD = 'PAUSE_SESSION';
export const SESSION_RESUME_CMD = 'RESUME_SESSION';
export const SESSION_END_CMD = 'END_SESSION';
export const SESSION_NEXT_DRILL_CMD = 'NEXT_DRILL';
export const SESSION_REGIME_PREFIX = 'REGIME:';
/**
 * Tells the watch which workout is running on the phone, as one atomic command:
 * WORKOUT:{"i":2,"n":"Push-ups, Squats","c":"Strength","p":"reps","m":["reps","heartRate","playerLoad"]}
 * The watch moves to drill i and switches to the sensors for profile p.
 */
export const SESSION_WORKOUT_PREFIX = 'WORKOUT:';

// ─── Ping / Connection Test Commands ───────────────────────────
export const PING_CMD = 'PING';
/** Sent to the watch when the athlete nears/leaves the venue boundary. */
export const GEOFENCE_WARN_CMD = 'GEOFENCE_WARN';
export const PONG_RESP = 'PONG';
// A watch busy streaming (or just woken) took longer than 3.5 s to answer: pings failed
// most of the time (pilot 2026-11-27)
export const PING_TIMEOUT_MS = 8_000;

