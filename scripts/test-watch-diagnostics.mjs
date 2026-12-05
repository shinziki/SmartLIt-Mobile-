// End-to-end check of the test-recording path without a watch or phone:
//   watch frames (Watch DiagnosticExport, real output of DiagnosticExportTest)
//   -> phone protocol (lib/watchDiagnosticsProtocol.ts, as react-native-ble-plx hands values over)
//   -> stored .csv.gz -> web portal decoder (Web/src/coach/watchRecordingFile.js)
//   -> must equal the original CSV from Watch/diagnostics, byte for byte.
//
// Run (Node 23.6+ for the .ts import):
//   cd Watch; .\gradlew.bat :app:testDebugUnitTest --tests "*DiagnosticExportTest*"
//   node Mobile/scripts/test-watch-diagnostics.mjs
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { base64ToBytes, fetchRecording, listRecordings } from '../lib/watchDiagnosticsProtocol.ts'
import { restoreRecording } from '../../Web/src/coach/watchRecordingFile.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const dir = join(root, 'Watch', 'app', 'build', 'diag-frames')
const frames = (name) => readFileSync(join(dir, name), 'utf8').split('\n').filter(Boolean)
const answers = { LIST: frames('list.frames'), OPEN: frames('open.frames') }
const source = readFileSync(join(dir, 'source.txt'), 'utf8').trim()
const original = new Uint8Array(readFileSync(source))

const WAIT = Buffer.from([0x57, 0, 0, 0, 0, 0, 0, 0, 0]).toString('base64') // 'W' frame

/** Plays the watch: answers from the recorded frames, with a delay, a lost read and a failed read. */
function fakeWatch() {
  let answer = []
  let cursor = 0
  let reads = 0
  let waitsLeft = 0
  return {
    async write(cmd) {
      if (cmd === 'LIST' || cmd.startsWith('OPEN:')) {
        answer = answers[cmd === 'LIST' ? 'LIST' : 'OPEN']
        cursor = 0
        waitsLeft = 2
      } else if (cmd.startsWith('SEEK:')) {
        cursor = Number(cmd.slice(5))
      }
    },
    async read() {
      reads++
      if (waitsLeft > 0) { waitsLeft--; return base64ToBytes(WAIT) }
      if (reads % 11 === 0) { cursor++; throw new Error('read lost on the way') } // the watch moved on
      if (reads % 13 === 0) cursor++ // a skipped chunk: the phone must SEEK back
      const f = answer[cursor++]
      return base64ToBytes(f ?? Buffer.from([0x45, 0, 0, 0, 0, 0, 0, 0, 0]).toString('base64'))
    },
  }
}

const link = fakeWatch()
const list = await listRecordings(link)
const name = source.split(/[\\/]/).pop()
const entry = list.find((f) => f.name === name)
if (!entry || entry.size !== original.length || entry.sid !== 'run-42') throw new Error(`listing wrong: ${JSON.stringify(list)}`)

const file = await fetchRecording(link, name)
const csv = await restoreRecording(file.gz, { sha256: file.sha256, rawBytes: file.size })
if (csv.length !== original.length || !csv.every((b, i) => b === original[i])) throw new Error('CSV differs from the original')

// A corrupted download must be refused
const bad = file.gz.slice(); bad[bad.length - 20] ^= 0xff
let refused = false
try { await restoreRecording(bad, { sha256: file.sha256, rawBytes: file.size }) } catch { refused = true }
if (!refused) throw new Error('corrupted file was accepted')

console.log(`PASS ${name}: ${original.length} bytes CSV, ${file.gz.length} bytes over Bluetooth, ` +
  `${answers.OPEN.length} chunks, byte-identical after the web portal's decode (sha256 ${file.sha256.slice(0, 12)}…)`)
