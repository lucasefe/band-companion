import { registerSW } from 'virtual:pwa-register'
import './styles.css'
import {
  cachedBlobUrl,
  cachedTrackIds,
  downloadTracks,
  ensureCached,
  offlineSupported,
  storageUsage,
} from './offline'
import { Player } from './player'
import { allTracks, loadSets, type Track } from './tracks'
import { UI } from './ui'
import { keepAwake, subscribeWakeLock } from './wakelock'

const root = document.getElementById('app')!
const audioEl = document.getElementById('audio') as HTMLAudioElement

const sets = loadSets()
const tracks = allTracks(sets)
const player = new Player(audioEl)

let updateSW: ((reload?: boolean) => Promise<void>) | null = null
let downloading = false
let selecting = 0 // token: a later tap wins over a download still in flight
let currentSrc: string | null = null

async function selectTrack(track: Track): Promise<void> {
  if (player.getState().track?.id === track.id && player.getState().status !== 'error') return
  const token = ++selecting
  try {
    // Songs play only from the offline cache: streaming 60 MB WAVs over venue Wi-Fi
    // stutters, and a blob: URL keeps the service worker's range slicing out of the audio path.
    ui.updateDownloading(track.id, { loaded: 0, total: 0 })
    await ensureCached([track.url], (progress) => {
      if (token === selecting) ui.updateDownloading(track.id, progress)
    })
    if (token !== selecting) return
    const src = await cachedBlobUrl(track.url)
    if (!src) throw new Error('Not available offline')
    if (token !== selecting) {
      URL.revokeObjectURL(src)
      return
    }
    if (currentSrc) URL.revokeObjectURL(currentSrc)
    currentSrc = src
    player.select(track, src)
    ui.updateDownloading(track.id, null)
    void refreshOfflineStatus()
  } catch (err) {
    if (token !== selecting) return
    const message = err instanceof Error ? err.message : 'Download failed'
    ui.updateDownloading(track.id, null, navigator.onLine ? message : 'Offline')
  }
}

const ui = new UI(root, sets, {
  onSelect(track) {
    keepAwake()
    void selectTrack(track)
  },
  onPlay() {
    keepAwake()
    player.play()
  },
  onPause() {
    player.pause()
  },
  onRestart() {
    player.restart()
  },
  onSeek(seconds) {
    player.seek(seconds)
  },
  onSelectSet(setId) {
    ui.selectSet(setId)
  },
  onDownload() {
    void downloadAll()
  },
  onReload() {
    void updateSW?.(true)
  },
  getTime() {
    return audioEl.currentTime
  },
})

player.attachMediaSession()
player.subscribe((state) => ui.updatePlayer(state))
subscribeWakeLock((status) => ui.updateWake(status))

async function refreshOfflineStatus(): Promise<void> {
  if (!offlineSupported || tracks.length === 0) {
    ui.updateOffline({ kind: 'hidden' })
    return
  }
  ui.updateOffline({ kind: 'checking' })
  const cached = await cachedTrackIds(tracks)
  ui.updateDownloads(cached)
  const missing = tracks.length - cached.size
  if (missing === 0) ui.updateOffline({ kind: 'ready', usage: await storageUsage() })
  else ui.updateOffline({ kind: 'missing', count: missing })
}

async function downloadAll(): Promise<void> {
  if (downloading) return
  downloading = true
  try {
    await downloadTracks(tracks, (progress) => ui.updateOffline({ kind: 'downloading', progress }))
    await refreshOfflineStatus()
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Download failed'
    ui.updateOffline({ kind: 'error', message: navigator.onLine ? message : 'Offline' })
  } finally {
    downloading = false
  }
}

void refreshOfflineStatus()

if ('serviceWorker' in navigator) {
  updateSW = registerSW({
    onNeedRefresh() {
      ui.showUpdateAvailable()
    },
  })
}
