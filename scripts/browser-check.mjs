// Drives headless Chrome through the DevTools protocol against a running
// `npm run dev:worker` (or preview): playback, lyrics, seeking, offline, tablet.
// Usage: node scripts/browser-check.mjs [base-url] [screenshot-dir]
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchChrome, reporter, sleep } from './cdp.mjs'

const BASE = process.argv[2] ?? 'http://127.0.0.1:8787'
const OUT = process.argv[3] ?? mkdtempSync(join(tmpdir(), 'band-check-'))
mkdirSync(OUT, { recursive: true })

const { check, exitCode } = reporter()

// Expectations come from the first song's own .lrc, so the suite follows the set list.
import { readFileSync, readdirSync } from 'node:fs'
const TRACKS = new URL('../tracks/', import.meta.url)
const setDir = readdirSync(TRACKS, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()[0]
const songDirs = readdirSync(new URL(`${setDir}/`, TRACKS), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()
const firstDir = songDirs[0]
const secondDir = songDirs[1]
const firstTitle = firstDir.replace(/^\s*\d+\s*[-._)]*\s*/, '').normalize('NFC')
const secondTitle = secondDir.replace(/^\s*\d+\s*[-._)]*\s*/, '').normalize('NFC')
const lrcFile = readdirSync(new URL(`${setDir}/${firstDir}/`, TRACKS)).find((f) => f.endsWith('.lrc'))
const lines = readFileSync(new URL(`${setDir}/${firstDir}/${lrcFile}`, TRACKS), 'utf8')
  .split(/\r?\n/)
  .map((l) => l.match(/^\[(\d+):(\d+(?:\.\d+)?)\](.+)$/))
  .filter((m) => m && m[3].trim().length > 3)
  .map((m) => ({ time: Number(m[1]) * 60 + Number(m[2]), text: m[3].trim() }))
const pick = (i) => lines[Math.min(i, lines.length - 1)]
const recordFile = new URL(`${setDir}/${firstDir}/backline.json`, TRACKS)
let firstArtist = null
try {
  firstArtist = JSON.parse(readFileSync(recordFile, 'utf8')).song?.artist ?? null
} catch {}
const L1 = pick(4) // a line well into the song
const L2 = pick(9) // a later line to tap
const js = JSON.stringify

const chrome = await launchChrome()
const shot = (page, name) => page.screenshot(join(OUT, `${name}.png`))

// --- Phone ---------------------------------------------------------------------

const phone = await chrome.newPage()
await phone.device(402, 874)
await phone.navigate(`${BASE}/`)
check('song list shown', await phone.waitFor('document.querySelectorAll(".song").length > 0', 5000))
await shot(phone, 'phone-list')
if (firstArtist) {
  check('song list shows the artist', await phone.evaluate(`document.querySelector(".song .song-artist")?.textContent === ${js(firstArtist)}`), await phone.evaluate('document.querySelector(".song .song-artist")?.textContent'))
}
check('songs start as not downloaded', await phone.waitFor('document.querySelectorAll(".song.is-missing").length === document.querySelectorAll(".song").length', 5000), await phone.evaluate('`${document.querySelectorAll(".song.is-missing").length}/${document.querySelectorAll(".song").length}`'))
await phone.evaluate('document.querySelector(".song").click()')
check('tapping a song downloads it first', await phone.waitFor('document.querySelector(".song").classList.contains("is-downloading") || !document.querySelector(".now-playing").hidden', 5000))
check('track loaded', await phone.waitFor('!document.querySelector(".now-playing").hidden', 60000))
check('plays from the cache, not the network', await phone.evaluate('document.getElementById("audio").currentSrc.startsWith("blob:")'), await phone.evaluate('document.getElementById("audio").currentSrc.slice(0, 30)'))
check('downloaded song no longer marked missing', await phone.waitFor('!document.querySelector(".song").classList.contains("is-missing") && document.querySelector(".song .song-dl").textContent === ""', 5000))
if (firstArtist) {
  check('now playing shows the artist', await phone.evaluate(`document.querySelector(".now-set").textContent.startsWith(${js(firstArtist)})`), await phone.evaluate('document.querySelector(".now-set").textContent'))
  check('source link opens outside the app', await phone.evaluate('(() => { const a = document.querySelector(".now-source"); return !a.hidden && a.target === "_blank" && /^https?:/.test(a.href) })()'))
}
check('lyrics view shown', await phone.evaluate('document.getElementById("app").classList.contains("view-lyrics")'))
check('lyrics rendered', (await phone.evaluate('document.querySelectorAll(".lyric").length')) > 10)
await shot(phone, 'phone-loaded')

await phone.evaluate('document.querySelector(".transport-play").click()')
check('playing', await phone.waitFor('document.getElementById("audio").currentTime > 1', 10000), `t=${await phone.evaluate('document.getElementById("audio").currentTime')}`)
check('no media error', await phone.evaluate('document.getElementById("audio").error === null'))
await phone.evaluate(`document.getElementById("audio").currentTime = ${L1.time + 0.3}`)
check('current line follows time', await phone.waitFor(`document.querySelector(".lyric.is-current")?.textContent === ${js(L1.text)}`, 3000), await phone.evaluate('document.querySelector(".lyric.is-current")?.textContent'))
await sleep(600)
await shot(phone, 'phone-playing')

// --- Seeking: tap a lyric line, drag the bar ----------------------------------

await phone.evaluate(`[...document.querySelectorAll(".lyric")].find((l) => l.textContent === ${js(L2.text)}).click()`)
check('tap lyric seeks', await phone.waitFor(`Math.abs(document.getElementById("audio").currentTime - ${L2.time}) < 1.5`, 3000), `t=${(await phone.evaluate('document.getElementById("audio").currentTime')).toFixed(2)}`)
check('tapped line is current', await phone.waitFor(`document.querySelector(".lyric.is-current")?.textContent === ${js(L2.text)}`, 2000))

const duration = await phone.evaluate('document.getElementById("audio").duration')
const expected = Math.floor(duration * 0.75)
const expectedLabel = `${Math.floor(expected / 60)}:${String(expected % 60).padStart(2, '0')}`
const bar = await phone.evaluate('(() => { const r = document.querySelector(".seek").getBoundingClientRect(); return { x: r.left + r.width * 0.25, y: r.top + r.height / 2, x2: r.left + r.width * 0.75 } })()')
await phone.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: bar.x, y: bar.y, button: 'left', clickCount: 1 })
await phone.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: bar.x2, y: bar.y, button: 'left' })
await sleep(100)
check('bar previews while dragging', await phone.evaluate(`document.querySelector(".seek").classList.contains("is-scrubbing") && document.querySelector(".time-elapsed").textContent === "${expectedLabel}"`), `${await phone.evaluate('document.querySelector(".time-elapsed").textContent')} (expected ${expectedLabel})`)
await phone.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: bar.x2, y: bar.y, button: 'left', clickCount: 1 })
check('drag bar seeks to 75%', await phone.waitFor(`Math.abs(document.getElementById("audio").currentTime - ${duration * 0.75}) < 2`, 3000), `t=${(await phone.evaluate('document.getElementById("audio").currentTime')).toFixed(1)} of ${duration.toFixed(1)}`)
check('bar back to live', await phone.evaluate('!document.querySelector(".seek").classList.contains("is-scrubbing")'))
await phone.evaluate('document.getElementById("audio").currentTime = 52')
await sleep(300)

// --- A second song: download-then-load again, playing from the cache -----------
await phone.evaluate('document.querySelector(".songs-back").click()')
await phone.evaluate(`[...document.querySelectorAll(".song")].find((b) => b.textContent.normalize("NFC").includes(${js(secondTitle)})).click()`)
check('second song downloaded and loaded', await phone.waitFor(`document.querySelector(".now-title").textContent.normalize("NFC") === ${js(secondTitle)} && !document.querySelector(".transport-play").disabled`, 60000), await phone.evaluate('document.querySelector(".now-title").textContent'))
check('second song starts at 0, paused', await phone.evaluate('document.getElementById("audio").paused && document.getElementById("audio").currentTime === 0'))
await phone.evaluate('document.querySelector(".transport-play").click()')
check('second song plays from a blob too', await phone.waitFor('document.getElementById("audio").currentTime > 1 && document.getElementById("audio").currentSrc.startsWith("blob:")', 10000))
await phone.evaluate('document.querySelector(".transport-pause").click()')

// --- Offline -------------------------------------------------------------------

check('offline chip visible', await phone.waitFor('!document.querySelector(".chip-offline").hidden'))
await phone.evaluate('document.querySelector(".chip-offline").click()')
check('download finished', await phone.waitFor('document.querySelector(".chip-offline").textContent.startsWith("Offline")', 60000), await phone.evaluate('document.querySelector(".chip-offline").textContent'))
check('service worker active', await phone.waitFor('navigator.serviceWorker.controller !== null', 10000))

await phone.offline(true)
await phone.navigate(`${BASE}/`)
check('offline reload shows the songs', (await phone.evaluate('document.querySelectorAll(".song").length')) > 0)
await phone.evaluate('document.querySelector(".song").click()')
await phone.waitFor('!document.querySelector(".now-playing").hidden', 10000)
await phone.evaluate('document.querySelector(".transport-play").click()')
check('offline playing', await phone.waitFor('document.getElementById("audio").currentTime > 1', 10000), `t=${await phone.evaluate('document.getElementById("audio").currentTime')}`)
check('offline no media error', await phone.evaluate('document.getElementById("audio").error === null'))
await shot(phone, 'phone-offline-playing')
await phone.evaluate('document.querySelector(".transport-pause").click()')
await phone.offline(false)

// --- Tablet --------------------------------------------------------------------

await phone.device(1024, 744)
await phone.navigate(`${BASE}/`)
await phone.evaluate('document.querySelector(".song").click()')
await sleep(300)
await phone.evaluate('document.querySelector(".transport-play").click()')
await phone.evaluate('document.getElementById("audio").currentTime = 52')
await sleep(800)
check('tablet shows both panes', await phone.evaluate('getComputedStyle(document.querySelector(".songs")).display !== "none" && getComputedStyle(document.querySelector(".lyrics")).display !== "none"'))
await shot(phone, 'tablet-playing')
await phone.evaluate('document.querySelector(".transport-pause").click()')

const errors = phone.consoleErrors().filter((text) => !text.includes('net::ERR_INTERNET_DISCONNECTED'))
check('no console errors', errors.length === 0, errors.join(' | '))

console.log(`\nscreenshots in ${OUT}`)
chrome.close()
process.exit(exitCode())
