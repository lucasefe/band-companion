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
let selecting = 0 // token: a later tap wins over a cache lookup still in flight
const caching = new Set<string>() // urls being stored in the background
let currentSrc: string | null = null

async function selectTrack(track: Track): Promise<void> {
  if (player.getState().track?.id === track.id && player.getState().status !== 'error') return
  const token = ++selecting
  // A downloaded song plays from a blob: URL (no network needed);
  // any other streams right away and is stored in the background for next time.
  const cached = await cachedBlobUrl(track.url).catch(() => null)
  if (token !== selecting) {
    if (cached) URL.revokeObjectURL(cached)
    return
  }
  if (currentSrc) URL.revokeObjectURL(currentSrc)
  currentSrc = cached
  player.select(track, cached ?? track.url)
  if (!cached) cacheInBackground(track.url)
}

// shortcut: a streamed song is fetched twice (the stream + this copy); share one download if data use matters.
function cacheInBackground(url: string): void {
  if (!offlineSupported || caching.has(url)) return
  caching.add(url)
  void ensureCached([url])
    .then(() => {
      if (!downloading) void refreshOfflineStatus()
    })
    .catch(() => {}) // best effort: the song is streaming anyway
    .finally(() => caching.delete(url))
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
