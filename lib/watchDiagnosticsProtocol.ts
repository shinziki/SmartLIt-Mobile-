/**
 * The Bluetooth protocol for a debug watch's test recordings (Watch: DiagnosticExport), with
 * no React Native imports so it can be checked in Node (scripts/test-watch-diagnostics.mjs).
 * See lib/watchDiagnostics.ts.
 */

const HEADER = 9;

// ─── Bytes ────────────────────────────────────────────────────

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_INDEX = (() => {
  const t = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64.length; i++) t[B64.charCodeAt(i)] = i;
  return t;
})();

/** Base64 (as react-native-ble-plx hands values over) to bytes. */
export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let o = 0;
  for (let i = 0; i + 1 < clean.length; i += 4) {
    const a = B64_INDEX[clean.charCodeAt(i)];
    const b = B64_INDEX[clean.charCodeAt(i + 1)];
    const c = i + 2 < clean.length ? B64_INDEX[clean.charCodeAt(i + 2)] : -1;
    const d = i + 3 < clean.length ? B64_INDEX[clean.charCodeAt(i + 3)] : -1;
    out[o++] = (a << 2) | (b >> 4);
    if (c >= 0) out[o++] = ((b & 15) << 4) | (c >> 2);
    if (d >= 0) out[o++] = ((c & 3) << 6) | d;
  }
  return out.subarray(0, o);
}

function utf8(bytes: Uint8Array): string {
  // The answers' JSON parts are short; percent-decoding handles any UTF-8 in titles
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += '%' + bytes[i].toString(16).padStart(2, '0');
  try {
    return decodeURIComponent(s);
  } catch {
    return String.fromCharCode(...bytes);
  }
}

// ─── One answer from the watch (see Watch DiagnosticExport) ──

export type DiagFrame = { status: 'D' | 'W' | 'E'; index: number; count: number; payload: Uint8Array };

export function parseFrame(bytes: Uint8Array): DiagFrame {
  if (bytes.length < HEADER) return { status: 'E', index: 0, count: 0, payload: new Uint8Array(0) };
  const int = (at: number) =>
    ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
  const s = String.fromCharCode(bytes[0]);
  return {
    status: s === 'D' || s === 'W' ? s : 'E',
    index: int(1),
    count: int(5),
    payload: bytes.subarray(HEADER),
  };
}

/** The transport the protocol runs over: a real watch, or a stand-in in tests. */
export interface DiagLink {
  write(command: string): Promise<void>;
  read(): Promise<Uint8Array>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Sends [command] and reads the whole answer, chunk by chunk. A chunk that arrives out of
 * order (a read lost on the way) is asked for again.
 */
export async function fetchAnswer(
  link: DiagLink,
  command: string,
  onChunk?: (done: number, count: number) => void
): Promise<Uint8Array> {
  await link.write(command);
  const parts: Uint8Array[] = [];
  let expect = 0;
  let count = -1;
  let waits = 0;
  /** Failed, lost or out-of-order reads since the last good chunk */
  let misses = 0;
  while (count < 0 || expect < count) {
    let frame: DiagFrame;
    try {
      frame = parseFrame(await link.read());
    } catch (e) {
      // A failed read may still have moved the watch on: ask for this chunk again
      if (++misses > 20) throw e;
      await sleep(200);
      await link.write(`SEEK:${expect}`);
      continue;
    }
    if (frame.status === 'W') {
      if (++waits > 300) throw new Error('The watch took too long to prepare the recording.');
      await sleep(100);
      continue;
    }
    if (frame.status === 'E') {
      if (++misses > 20) throw new Error('The watch stopped answering. Try again.');
      await link.write(`SEEK:${expect}`);
      continue;
    }
    if (frame.index !== expect) {
      if (++misses > 20) throw new Error('Too many lost pieces. Move the phone closer and try again.');
      await link.write(`SEEK:${expect}`);
      continue;
    }
    parts.push(frame.payload.slice());
    // The limits are for misses in a row: a long transfer may lose the odd read
    misses = 0;
    waits = 0;
    count = frame.count;
    expect++;
    onChunk?.(expect, count);
  }
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export type WatchRecording = {
  name: string;
  size: number;
  sid: string | null;
  title: string | null;
};

export type RecordingFile = {
  name: string;
  size: number;
  sha256: string;
  /** The gzip-compressed CSV, exactly as the watch sent it */
  gz: Uint8Array;
};

/** Thrown when the watch won't hand anything out yet (a session is running). */
export class WatchBusyError extends Error {}

function refusal(why: string | undefined): Error {
  if (why === 'session') {
    return new WatchBusyError(
      'A session is still running on the watch. Finish it first (wake the watch screen if it already ended), then try again.'
    );
  }
  return new Error(`The watch could not send it (${why || 'unknown reason'}).`);
}

export async function listRecordings(link: DiagLink): Promise<WatchRecording[]> {
  const res = JSON.parse(utf8(await fetchAnswer(link, 'LIST')));
  if (!res.ok) throw refusal(res.why);
  return (res.files ?? []) as WatchRecording[];
}

export async function fetchRecording(
  link: DiagLink,
  name: string,
  onChunk?: (done: number, count: number) => void
): Promise<RecordingFile> {
  const blob = await fetchAnswer(link, `OPEN:${name}`, onChunk);
  const nl = blob.indexOf(10);
  const header = JSON.parse(utf8(nl >= 0 ? blob.subarray(0, nl) : blob));
  if (!header.ok) throw refusal(header.why);
  const gz = blob.slice(nl + 1);
  if (header.name !== name || gz.length !== header.gz || !/^[0-9a-f]{64}$/.test(header.sha256)) {
    throw new Error(`${name} arrived incomplete. Try again.`);
  }
  return { name, size: header.size, sha256: header.sha256, gz };
}
