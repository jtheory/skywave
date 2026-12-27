import './style.css'
import { StorageService } from './services/storage'
import { AuthService } from './services/auth'
import { BlueskyService } from './services/bluesky'
import { ThemeService } from './services/theme'
import { ProjectData } from './types'
import { FrameFeatures, extractFrameFeatures, demoFeatures, findBestSection, decodeAudio, sliceAudio } from './utils/audioFeatures'
import { Cue, parseSubtitles, wordsToCues, timePlainText, cuesToSrt, transcriptText } from './utils/captions'
import { Engine, SceneConfig, loadFonts } from './render/engine'
import { TEMPLATES, ASPECTS, Aspect, Persona, Template, getTemplate } from './render/templates'
import { accentFromImage } from './render/color'
import { ClipSelector, ClipRange } from './ui/clipSelector'
import type { ExportResult } from './utils/videoExport'

const FPS = 30
const MAX_CLIP = 180 // Bluesky video limit (seconds)
const MIN_CLIP = 3
const POST_LIMIT = 300
const THUMB_W = 240

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T

function fmtTime(t: number): string {
  const m = Math.floor(t / 60), s = Math.floor(t % 60), ds = Math.floor((t % 1) * 10)
  return `${m}:${String(s).padStart(2, '0')}.${ds}`
}

function graphemes(s: string): number {
  return [...new Intl.Segmenter().segment(s)].length
}

function escapeHtml(s: string): string {
  const d = document.createElement('div')
  d.textContent = s
  return d.innerHTML
}

let artCounter = 0

class SkyWaveApp {
  private storage = new StorageService()
  private auth: AuthService
  private bluesky: BlueskyService

  // Project state
  private persona: Persona = 'music'
  private template: Template = TEMPLATES[0]
  private aspect: Aspect = '1:1'
  private accentOverride: string | null = null
  private art: ImageBitmap | null = null
  private artDataUrl: string | undefined
  private captions: Cue[] = []

  // Audio state
  private audioBuffer: AudioBuffer | null = null
  private features: FrameFeatures | null = null
  private clip: ClipRange = { start: 0, length: 8 }

  // Rendering
  private engine!: Engine
  private previewCtx!: CanvasRenderingContext2D
  private thumbs: { engine: Engine; ctx: CanvasRenderingContext2D; id: string }[] = []
  private clipSelector!: ClipSelector
  private player = new Audio()
  private lastPreviewFrame = -1
  private thumbClock = 0

  // Export / post
  private result: ExportResult | null = null
  private resultStale = false
  private exportAbort: AbortController | null = null
  private pendingPostAfterLogin = false

  constructor() {
    new ThemeService()
    this.auth = new AuthService(this.storage, (ok, handle) => this.onAuthChange(ok, handle))
    this.bluesky = new BlueskyService(() => this.auth.getAgent())
    document.querySelector<HTMLDivElement>('#app')!.innerHTML = this.html()
    this.restoreProject()
    this.setup()
    if (this.auth.getAuthState()) this.auth.restoreSession()
  }

  // ------------------------------------------------------------------ markup

  private html(): string {
    const aspectButtons = (Object.keys(ASPECTS) as Aspect[]).map((a) =>
      `<button type="button" class="seg" data-aspect="${a}"><span class="aspect-icon" style="aspect-ratio:${ASPECTS[a].w}/${ASPECTS[a].h}"></span>${a}</button>`).join('')
    return `
    <header class="topbar">
      <a class="brand" href="/"><img src="/logo.svg" alt="SkyWave" height="30"></a>
      <div class="account" id="account">
        <button type="button" class="ghost-button" id="connect-button">Connect Bluesky</button>
        <span id="account-handle" hidden></span>
        <button type="button" class="link-button" id="logout-button" hidden>Log out</button>
      </div>
    </header>

    <main class="studio">
      <section class="controls">
        <div class="step">
          <h2><span class="num">1</span>Audio</h2>
          <label id="dropzone" class="dropzone">
            <input type="file" id="audio-input" accept="audio/*,.mp3,.wav,.m4a,.aac,.flac,.ogg,.opus" hidden>
            <strong>Drop a track or episode here</strong>
            <span>or click to browse · MP3, WAV, M4A, FLAC · never leaves your device</span>
          </label>
          <div id="audio-loaded" class="file-row" hidden>
            <span class="file-icon">♪</span>
            <span id="audio-name" class="file-name"></span>
            <span id="audio-duration" class="muted"></span>
            <button type="button" class="link-button" id="audio-change">Change</button>
          </div>
        </div>

        <div class="step">
          <h2><span class="num">2</span>Template</h2>
          <div class="tabs" role="tablist">
            <button type="button" class="tab" data-persona="music" role="tab">Music</button>
            <button type="button" class="tab" data-persona="visual" role="tab">Visualizer</button>
            <button type="button" class="tab" data-persona="podcast" role="tab">Podcast</button>
          </div>
          <div id="template-grid" class="template-grid"></div>
        </div>

        <div class="step">
          <h2><span class="num">3</span>Look</h2>
          <div class="field-grid">
            <label class="field"><span>Title</span><input id="title" maxlength="80" placeholder="Track or episode title"></label>
            <label class="field"><span>Subtitle</span><input id="subtitle" maxlength="100" placeholder="Artist, show name, or a hook"></label>
          </div>
          <div class="look-row">
            <div class="field">
              <span>Artwork</span>
              <div class="art-picker">
                <label class="art-thumb" id="art-thumb" title="Choose artwork">
                  <input type="file" id="art-input" accept="image/*" hidden>
                  <span id="art-empty">+</span>
                </label>
                <button type="button" class="link-button" id="art-remove" hidden>Remove</button>
              </div>
            </div>
            <div class="field">
              <span>Accent</span>
              <div class="accent-row">
                <button type="button" class="chip" id="accent-auto">Auto</button>
                <input type="color" id="accent-input" value="#38bdf8" title="Pick accent colour">
              </div>
            </div>
            <div class="field">
              <span>Shape</span>
              <div class="segmented" id="aspect-group">${aspectButtons}</div>
            </div>
          </div>
        </div>

        <div class="step">
          <h2><span class="num">4</span>Captions <span id="captions-hint" class="muted small"></span></h2>
          <div class="button-row">
            <span class="split-button">
              <button type="button" class="secondary-button" id="transcribe-button">Auto-transcribe</button>
              <select id="transcribe-lang" aria-label="Spoken language" title="Spoken language"><option value="en">English</option><option value="es">Español</option><option value="fr">Français</option><option value="de">Deutsch</option><option value="pt">Português</option><option value="it">Italiano</option><option value="nl">Nederlands</option><option value="ja">日本語</option><option value="ko">한국어</option><option value="zh">中文</option><option value="pl">Polski</option><option value="sv">Svenska</option><option value="tr">Türkçe</option><option value="uk">Українська</option><option value="hi">हिन्दी</option><option value="ar">العربية</option></select>
            </span>
            <label class="secondary-button">Import .srt / .vtt<input type="file" id="captions-file" accept=".srt,.vtt,text/vtt" hidden></label>
            <button type="button" class="secondary-button" id="captions-paste">Paste text</button>
          </div>
          <div id="captions-status" class="status-line" hidden></div>
          <div id="paste-panel" class="paste-panel" hidden>
            <textarea id="paste-text" rows="4" placeholder="Paste the words spoken (or lyrics) in this clip. SkyWave spreads them over the speech it hears; fine-tune in the SRT below."></textarea>
            <div class="button-row"><button type="button" class="secondary-button" id="paste-apply">Time it</button></div>
          </div>
          <details id="captions-editor" class="captions-editor">
            <summary>Edit captions (SRT) <span id="captions-count" class="muted"></span></summary>
            <textarea id="captions-srt" rows="8" spellcheck="false"></textarea>
            <div class="button-row">
              <button type="button" class="link-button" id="captions-clear">Clear captions</button>
            </div>
          </details>
        </div>

        <div class="step">
          <h2><span class="num">5</span>Clip <span id="clip-readout" class="muted small"></span></h2>
          <canvas id="clip-canvas" class="clip-canvas"></canvas>
          <div class="button-row">
            <div class="chips" id="length-chips">
              <button type="button" class="chip" data-len="15">15s</button>
              <button type="button" class="chip" data-len="30">30s</button>
              <button type="button" class="chip" data-len="60">60s</button>
              <button type="button" class="chip" data-len="max">Max</button>
            </div>
            <button type="button" class="secondary-button" id="best-part">Find the best part</button>
          </div>
          <p class="muted small">Drag the highlighted window to choose what goes in the video. Bluesky allows up to 3 minutes; 15–45s clips perform best in the feed.</p>
        </div>
      </section>

      <section class="stage">
        <div class="preview-card">
          <div class="preview-frame" id="preview-frame">
            <canvas id="preview"></canvas>
            <button type="button" class="play-button" id="play-button" aria-label="Play preview">▶</button>
            <div id="preview-hint" class="preview-hint">Template preview · add audio to see your track</div>
          </div>
          <div class="transport">
            <span id="time-readout" class="muted">0:00.0</span>
            <span class="muted small">Live preview · what you see is what gets exported</span>
          </div>
        </div>

        <div class="export-card">
          <button type="button" class="primary-button wide" id="export-button" disabled>Create video</button>
          <div id="export-progress" class="progress" hidden><div class="progress-bar" id="export-bar"></div><span id="export-label"></span><button type="button" class="link-button" id="export-cancel">Cancel</button></div>
          <div id="export-error" class="status error" hidden></div>
          <div id="result" hidden>
            <video id="result-video" controls playsinline loop></video>
            <div class="result-meta">
              <span id="result-stats" class="muted small"></span>
              <a id="download-link" class="link-button" download>Download MP4</a>
            </div>
            <div id="stale-note" class="status info" hidden>You changed something since this was made — create it again to include your changes.</div>
            <div class="post-box">
              <label class="field"><span>Post text <span id="char-counter" class="muted small">0 / ${POST_LIMIT}</span></span>
                <textarea id="post-text" rows="3" placeholder="Say something about it… (optional)"></textarea></label>
              <details class="reply-details">
                <summary>Reply to a post instead</summary>
                <input id="reply-url" placeholder="https://bsky.app/profile/…/post/…">
              </details>
              <button type="button" class="primary-button wide" id="post-button">Post to Bluesky</button>
              <div id="post-status" class="status" hidden></div>
            </div>
          </div>
        </div>
      </section>
    </main>

    <dialog id="auth-dialog" class="auth-dialog">
      <form id="auth-form" method="dialog">
        <h2>Connect to Bluesky</h2>
        <p class="muted small">Use an <strong>app password</strong>, never your main password. Create one in Bluesky under Settings → Privacy and security → App passwords.</p>
        <label class="field"><span>Handle</span><input id="handle" autocomplete="username" placeholder="you.bsky.social" required></label>
        <label class="field"><span>App password</span><input id="app-password" type="password" autocomplete="current-password" placeholder="xxxx-xxxx-xxxx-xxxx" required></label>
        <label class="check"><input type="checkbox" id="remember"> Remember on this device</label>
        <div id="auth-status" class="status" hidden></div>
        <div class="button-row end">
          <button type="button" class="secondary-button" id="auth-cancel">Cancel</button>
          <button type="submit" class="primary-button" id="auth-submit">Connect</button>
        </div>
      </form>
    </dialog>`
  }

  // ------------------------------------------------------------------ setup

  private setup(): void {
    const canvas = $<HTMLCanvasElement>('preview')
    this.previewCtx = canvas.getContext('2d')!
    this.engine = new Engine(demoFeatures(), this.sceneConfig(), false)
    this.resizePreview()

    this.clipSelector = new ClipSelector($<HTMLCanvasElement>('clip-canvas'), {
      min: MIN_CLIP,
      max: MAX_CLIP,
      onChange: (r, final) => { this.clip = r; this.onClipChanged(final) },
      onSeek: (t) => this.seek(t),
    })

    this.bindInputs()
    this.renderTemplateGrid()
    this.syncControls()
    this.player.addEventListener('ended', () => this.setPlaying(false))
    loadFonts().then(() => { this.lastPreviewFrame = -1 })
    requestAnimationFrame((t) => this.tick(t))
  }

  private sceneConfig(): SceneConfig {
    const { w, h } = ASPECTS[this.aspect]
    return {
      template: this.template,
      width: w,
      height: h,
      art: this.art,
      accent: this.accent(),
      title: ($<HTMLInputElement>('title')?.value ?? '').trim(),
      subtitle: ($<HTMLInputElement>('subtitle')?.value ?? '').trim(),
      captions: this.audioBuffer ? this.captions : this.demoCaptions(),
      clipStart: this.audioBuffer ? this.clip.start : 0,
      clipLength: this.audioBuffer ? this.clip.length : 8,
    }
  }

  /** Example caption so podcast thumbnails/preview show what captions look like. */
  private demoCaptions(t: Template = this.template): Cue[] {
    if (t.persona !== 'podcast') return []
    const text = 'This is how your words will appear, highlighted as they are spoken.'
    return wordsToCues(text.split(' ').map((w, i) => ({ text: w, start: 0.4 + i * 0.32, end: 0.4 + (i + 1) * 0.32 })))
  }

  private accent(): string {
    if (this.accentOverride) return this.accentOverride
    return this.art ? accentFromImage(this.art) : this.persona === 'podcast' ? '#fbbf24' : this.persona === 'visual' ? '#a78bfa' : '#38bdf8'
  }

  /** Something visual changed: update preview + thumbnails, mark export stale. */
  private refresh(): void {
    this.engine.update(this.sceneConfig())
    for (const th of this.thumbs) th.engine.update(this.thumbConfig(getTemplate(th.id)))
    this.lastPreviewFrame = -1
    this.markStale()
    this.saveProject()
  }

  private markStale(): void {
    if (this.result) {
      this.resultStale = true
      $('stale-note').hidden = false
    }
  }

  private resizePreview(): void {
    const { w, h } = ASPECTS[this.aspect]
    const canvas = $<HTMLCanvasElement>('preview')
    canvas.width = w
    canvas.height = h
    const frame = $('preview-frame')
    frame.style.aspectRatio = `${w} / ${h}`
    // Fit within both the column width and 68% of the viewport height
    frame.style.width = `min(100%, calc(68vh * ${w / h}))`
    this.lastPreviewFrame = -1
  }

  // ------------------------------------------------------------------ templates

  /** Thumbnails are always square so the grid stays tidy; the preview shows the real shape. */
  private thumbConfig(t: Template): SceneConfig {
    const base = this.sceneConfig()
    const caps = this.audioBuffer && this.captions.length ? this.captions : this.demoCaptions(t)
    return { ...base, template: t, width: THUMB_W, height: THUMB_W, captions: caps,
      title: base.title || (t.persona === 'podcast' ? 'Episode 12' : 'Night Drive'),
      subtitle: base.subtitle || (t.persona === 'podcast' ? 'The Show' : 'New single') }
  }

  private renderTemplateGrid(): void {
    const grid = $('template-grid')
    grid.innerHTML = ''
    this.thumbs = []
    for (const t of TEMPLATES.filter((t) => t.persona === this.persona)) {
      const card = document.createElement('button')
      card.type = 'button'
      card.className = 'template-card' + (t.id === this.template.id ? ' selected' : '')
      card.dataset.id = t.id
      const canvas = document.createElement('canvas')
      const cfg = this.thumbConfig(t)
      canvas.width = cfg.width
      canvas.height = cfg.height
      card.innerHTML = `<span class="template-name">${t.name}</span><span class="template-blurb">${t.blurb}</span>`
      card.prepend(canvas)
      card.addEventListener('click', () => this.selectTemplate(t))
      grid.appendChild(card)
      this.thumbs.push({ engine: new Engine(this.features ?? demoFeatures(), cfg, false), ctx: canvas.getContext('2d')!, id: t.id })
    }
  }

  private selectTemplate(t: Template): void {
    const aspectWasDefault = this.aspect === this.template.aspect
    this.template = t
    // Follow the template's recommended shape unless the user picked their own
    if (aspectWasDefault) { this.aspect = t.aspect; this.resizePreview() }
    document.querySelectorAll('.template-card').forEach((c) => c.classList.toggle('selected', (c as HTMLElement).dataset.id === t.id))
    this.syncControls()
    this.refresh()
  }

  private setPersona(p: Persona): void {
    if (p === this.persona) return
    this.persona = p
    const first = TEMPLATES.find((t) => t.persona === p)!
    this.renderTemplateGrid()
    this.selectTemplate(first)
  }

  // ------------------------------------------------------------------ inputs

  private bindInputs(): void {
    // Audio
    const audioInput = $<HTMLInputElement>('audio-input')
    audioInput.addEventListener('change', () => { const f = audioInput.files?.[0]; if (f) this.loadAudio(f) })
    $('audio-change').addEventListener('click', () => audioInput.click())
    const dz = $('dropzone')
    for (const target of [dz, document.body]) {
      target.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('dragging') })
      target.addEventListener('dragleave', () => dz.classList.remove('dragging'))
      target.addEventListener('drop', (e) => {
        e.preventDefault()
        dz.classList.remove('dragging')
        const file = (e as DragEvent).dataTransfer?.files?.[0]
        if (!file) return
        if (file.type.startsWith('image/')) this.loadArt(file)
        else this.loadAudio(file)
      })
    }

    // Persona tabs + aspect
    document.querySelectorAll<HTMLElement>('[data-persona]').forEach((b) =>
      b.addEventListener('click', () => this.setPersona(b.dataset.persona as Persona)))
    document.querySelectorAll<HTMLElement>('[data-aspect]').forEach((b) =>
      b.addEventListener('click', () => {
        this.aspect = b.dataset.aspect as Aspect
        this.resizePreview()
        this.syncControls()
        this.refresh()
      }))

    // Text
    for (const id of ['title', 'subtitle']) $(id).addEventListener('input', () => this.refresh())

    // Art + accent
    const artInput = $<HTMLInputElement>('art-input')
    artInput.addEventListener('change', () => { const f = artInput.files?.[0]; if (f) this.loadArt(f) })
    $('art-remove').addEventListener('click', () => { this.setArt(null); artInput.value = '' })
    $('accent-auto').addEventListener('click', () => { this.accentOverride = null; this.syncControls(); this.refresh() })
    $<HTMLInputElement>('accent-input').addEventListener('input', (e) => {
      this.accentOverride = (e.target as HTMLInputElement).value
      this.syncControls()
      this.refresh()
    })

    // Captions
    $('transcribe-button').addEventListener('click', () => this.autoTranscribe())
    const lang = $<HTMLSelectElement>('transcribe-lang')
    const browserLang = (navigator.language || 'en').slice(0, 2).toLowerCase()
    if ([...lang.options].some((o) => o.value === browserLang)) lang.value = browserLang
    $<HTMLInputElement>('captions-file').addEventListener('change', async (e) => {
      const f = (e.target as HTMLInputElement).files?.[0]
      if (!f) return
      const cues = parseSubtitles(await f.text())
      if (!cues.length) return this.captionStatus('Couldn’t read any captions from that file.', 'error')
      this.setCaptions(cues)
      this.captionStatus(`Imported ${cues.length} captions.`, 'success')
      ;(e.target as HTMLInputElement).value = ''
    })
    $('captions-paste').addEventListener('click', () => { const p = $('paste-panel'); p.hidden = !p.hidden; if (!p.hidden) $('paste-text').focus() })
    $('paste-apply').addEventListener('click', () => {
      if (!this.features) return this.captionStatus('Add audio first so the text can be timed to it.', 'error')
      const cues = timePlainText($<HTMLTextAreaElement>('paste-text').value, this.features, this.clip.start, this.clip.start + this.clip.length)
      if (!cues.length) return this.captionStatus('Nothing to time — paste some text first.', 'error')
      this.setCaptions(cues)
      $('paste-panel').hidden = true
      this.captionStatus(`Timed ${cues.length} captions across the clip. Check them in the preview; edit the SRT to adjust.`, 'success')
    })
    $<HTMLTextAreaElement>('captions-srt').addEventListener('input', (e) => {
      this.captions = parseSubtitles((e.target as HTMLTextAreaElement).value)
      $('captions-count').textContent = this.captions.length ? `(${this.captions.length})` : ''
      this.refresh()
    })
    $('captions-clear').addEventListener('click', () => { this.setCaptions([]); this.captionStatus('', 'info') })

    // Clip
    document.querySelectorAll<HTMLElement>('[data-len]').forEach((b) => b.addEventListener('click', () => {
      if (!this.audioBuffer) return
      const dur = this.audioBuffer.duration
      const len = b.dataset.len === 'max' ? Math.min(MAX_CLIP, dur) : Math.min(Number(b.dataset.len), dur)
      this.clip = { start: Math.max(0, Math.min(this.clip.start, dur - len)), length: len }
      this.onClipChanged(true)
    }))
    $('best-part').addEventListener('click', () => {
      if (!this.features) return
      this.clip = { start: findBestSection(this.features, this.clip.length), length: this.clip.length }
      this.onClipChanged(true)
      this.seek(this.clip.start)
      this.setPlaying(true)
    })

    // Preview transport
    $('play-button').addEventListener('click', () => this.setPlaying(this.player.paused))
    $('preview').addEventListener('click', () => this.setPlaying(this.player.paused))

    // Export + post
    $('export-button').addEventListener('click', () => this.exportVideo())
    $('export-cancel').addEventListener('click', () => this.exportAbort?.abort())
    $('post-button').addEventListener('click', () => this.post())
    const postText = $<HTMLTextAreaElement>('post-text')
    postText.addEventListener('input', () => { this.updateCounter(); this.saveProject() })

    // Auth
    $('connect-button').addEventListener('click', () => this.openAuth())
    $('logout-button').addEventListener('click', () => this.auth.logout())
    $('auth-cancel').addEventListener('click', () => { this.pendingPostAfterLogin = false; $<HTMLDialogElement>('auth-dialog').close() })
    $('auth-form').addEventListener('submit', (e) => { e.preventDefault(); this.login() })
  }

  /** Reflect state in buttons/tabs. */
  private syncControls(): void {
    document.querySelectorAll<HTMLElement>('[data-persona]').forEach((b) => b.classList.toggle('active', b.dataset.persona === this.persona))
    document.querySelectorAll<HTMLElement>('[data-aspect]').forEach((b) => b.classList.toggle('active', b.dataset.aspect === this.aspect))
    $('accent-auto').classList.toggle('active', !this.accentOverride)
    $<HTMLInputElement>('accent-input').value = this.accent()
    $('captions-hint').textContent = this.template.captions === 'yes'
      ? '· recommended: most people watch with the sound off'
      : '· optional, e.g. a lyric line'
    const art = $('art-thumb')
    art.style.backgroundImage = this.artDataUrl ? `url(${this.artDataUrl})` : ''
    $('art-empty').hidden = !!this.artDataUrl
    $('art-remove').hidden = !this.artDataUrl
    $<HTMLButtonElement>('export-button').disabled = !this.audioBuffer
    $<HTMLButtonElement>('transcribe-button').disabled = !this.audioBuffer
    $<HTMLSelectElement>('transcribe-lang').disabled = !this.audioBuffer
    $<HTMLButtonElement>('best-part').disabled = !this.audioBuffer
    $('preview-hint').hidden = !!this.audioBuffer
  }

  // ------------------------------------------------------------------ audio

  private async loadAudio(file: File): Promise<void> {
    this.setPlaying(false)
    $('audio-name').textContent = file.name
    $('audio-duration').textContent = 'Analysing…'
    $('audio-loaded').hidden = false
    $('dropzone').hidden = true
    try {
      const buffer = await decodeAudio(file)
      this.audioBuffer = buffer
      this.features = extractFrameFeatures(buffer, FPS)
    } catch (e) {
      console.error(e)
      $('audio-duration').textContent = ''
      $('audio-name').textContent = 'Couldn’t read that file — try MP3, WAV or M4A.'
      $('dropzone').hidden = false
      return
    }
    const dur = this.audioBuffer.duration
    $('audio-duration').textContent = fmtTime(dur).replace(/\.\d$/, '')
    URL.revokeObjectURL(this.player.src)
    this.player.src = URL.createObjectURL(file)

    // Sensible default clip: whole thing if short, else the best 30s (music)
    // or the first minute (podcast - the user will want to pick their quote).
    if (dur <= 60) this.clip = { start: 0, length: dur }
    else if (this.persona !== 'podcast') this.clip = { start: findBestSection(this.features!, 30), length: 30 }
    else this.clip = { start: 0, length: 60 }

    // Drop captions that belonged to a different file
    if (this.captions.length && this.captions[this.captions.length - 1].start > dur) this.setCaptions([])

    if (!$<HTMLInputElement>('title').value) $<HTMLInputElement>('title').value = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ')
    this.engine.setFeatures(this.features!)
    for (const th of this.thumbs) th.engine.setFeatures(this.features!)
    this.clipSelector.setTrack(this.features!.rms, dur)
    this.result = null
    $('result').hidden = true
    this.onClipChanged(true)
    this.syncControls()
  }

  private onClipChanged(final: boolean): void {
    this.clipSelector.setRange(this.clip)
    const { start, length } = this.clip
    $('clip-readout').textContent = this.audioBuffer ? `· ${fmtTime(start)} – ${fmtTime(start + length)} (${Math.round(length)}s)` : ''
    if (final) {
      this.refresh()
      if (this.player.currentTime < start || this.player.currentTime > start + length) this.seek(start)
    } else {
      this.engine.update({ clipStart: start, clipLength: length })
      this.lastPreviewFrame = -1
    }
  }

  // ------------------------------------------------------------------ art

  private async loadArt(file: File): Promise<void> {
    try {
      const bmp = await createImageBitmap(file)
      // Keep a downscaled copy for rendering + persistence
      const max = 1200
      const scale = Math.min(1, max / Math.max(bmp.width, bmp.height))
      const c = document.createElement('canvas')
      c.width = Math.round(bmp.width * scale)
      c.height = Math.round(bmp.height * scale)
      c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height)
      bmp.close()
      await this.setArtFromDataUrl(c.toDataURL('image/jpeg', 0.88))
    } catch {
      alert('Couldn’t read that image.')
    }
  }

  private async setArtFromDataUrl(url: string): Promise<void> {
    const blob = await (await fetch(url)).blob()
    const bmp = await createImageBitmap(blob)
    ;(bmp as any).__id = ++artCounter
    this.setArt(bmp, url)
  }

  private setArt(bmp: ImageBitmap | null, url?: string): void {
    this.art = bmp
    this.artDataUrl = url
    this.syncControls()
    this.refresh()
  }

  // ------------------------------------------------------------------ captions

  private setCaptions(cues: Cue[]): void {
    this.captions = cues
    $<HTMLTextAreaElement>('captions-srt').value = cuesToSrt(cues)
    $('captions-count').textContent = cues.length ? `(${cues.length})` : ''
    this.refresh()
  }

  private captionStatus(msg: string, type: 'info' | 'success' | 'error'): void {
    const el = $('captions-status')
    el.hidden = !msg
    el.className = `status-line ${type}`
    el.textContent = msg
  }

  private async autoTranscribe(): Promise<void> {
    if (!this.audioBuffer) return
    const btn = $<HTMLButtonElement>('transcribe-button')
    btn.disabled = true
    try {
      const { transcribe } = await import('./utils/transcribe')
      const language = $<HTMLSelectElement>('transcribe-lang').value
      const words = await transcribe(this.audioBuffer, this.clip.start, this.clip.length, language, (m) => this.captionStatus(m, 'info'))
      if (!words.length) { this.captionStatus('No speech found in this clip.', 'error'); return }
      // Keep captions outside the clip; replace those inside it
      const end = this.clip.start + this.clip.length
      const outside = this.captions.filter((c) => c.end <= this.clip.start || c.start >= end)
      this.setCaptions([...outside, ...wordsToCues(words)].sort((a, b) => a.start - b.start))
      this.captionStatus(`Transcribed ${words.length} words. Check the spelling of names in the SRT editor.`, 'success')
    } catch (e: any) {
      console.error(e)
      this.captionStatus(`Transcription failed: ${e.message || e}`, 'error')
    } finally {
      btn.disabled = false
    }
  }

  /** Dev/test helper: render a clip frame at `t` seconds with the given template + aspect. */
  debugFrame(templateId: string, aspect: Aspect, t: number): string {
    const tpl = getTemplate(templateId)
    if (tpl.persona !== this.persona) this.setPersona(tpl.persona)
    this.selectTemplate(tpl)
    this.aspect = aspect
    this.resizePreview()
    this.refresh()
    this.engine.render(this.previewCtx, Math.round(t * FPS))
    this.lastPreviewFrame = Math.round(t * FPS)
    return $<HTMLCanvasElement>('preview').toDataURL('image/jpeg', 0.85)
  }

  // ------------------------------------------------------------------ playback

  private seek(t: number): void {
    if (!this.audioBuffer) return
    this.player.currentTime = t
    this.clipSelector.setPlayhead(t)
    this.lastPreviewFrame = -1
  }

  private setPlaying(play: boolean): void {
    if (play && this.audioBuffer) {
      const { start, length } = this.clip
      if (this.player.currentTime < start || this.player.currentTime >= start + length - 0.05) this.player.currentTime = start
      this.player.play()
    } else {
      this.player.pause()
    }
    $('play-button').textContent = play && this.audioBuffer ? '❚❚' : '▶'
    $('play-button').classList.toggle('playing', play && !!this.audioBuffer)
  }

  private tick(now: number): void {
    let frame: number
    if (this.audioBuffer) {
      const { start, length } = this.clip
      if (!this.player.paused && this.player.currentTime >= start + length) this.player.currentTime = start // loop like the feed does
      const t = Math.max(0, this.player.currentTime - start)
      frame = Math.min(this.engine.frameCount - 1, Math.floor(t * FPS))
      if (!this.player.paused) this.clipSelector.setPlayhead(this.player.currentTime)
      $('time-readout').textContent = `${fmtTime(t)} / ${fmtTime(length)}`
    } else {
      frame = Math.floor((now / 1000) * FPS) % this.engine.frameCount // demo loop
    }
    if (frame !== this.lastPreviewFrame) {
      this.engine.render(this.previewCtx, frame)
      this.lastPreviewFrame = frame
    }
    // Thumbnails animate at ~15fps
    if (now - this.thumbClock > 66) {
      this.thumbClock = now
      const tf = Math.floor((now / 1000) * FPS)
      for (const th of this.thumbs) th.engine.render(th.ctx, tf % th.engine.frameCount)
    }
    requestAnimationFrame((t) => this.tick(t))
  }

  // ------------------------------------------------------------------ export

  private async exportVideo(): Promise<void> {
    if (!this.audioBuffer) return
    this.setPlaying(false)
    const btn = $<HTMLButtonElement>('export-button')
    btn.disabled = true
    $('export-error').hidden = true
    $('export-progress').hidden = false
    this.exportAbort = new AbortController()
    const bar = $('export-bar'), label = $('export-label')
    // Export uses its own engine so the live preview keeps working
    const engine = new Engine(this.features!, this.sceneConfig())
    try {
      await loadFonts()
      const { exportVideo } = await import('./utils/videoExport')
      const audio = sliceAudio(this.audioBuffer, this.clip.start, this.clip.length)
      const result = await exportVideo(engine, audio, (p, l) => {
        bar.style.width = `${Math.round(p * 100)}%`
        label.textContent = `${l} ${Math.round(p * 100)}%`
      }, this.exportAbort.signal)
      this.showResult(result)
    } catch (e: any) {
      if (e?.name !== 'AbortError') {
        console.error(e)
        const el = $('export-error')
        el.hidden = false
        el.textContent = `Couldn’t create the video: ${e?.message || e}`
      }
    } finally {
      $('export-progress').hidden = true
      bar.style.width = '0'
      btn.disabled = false
      this.exportAbort = null
    }
  }

  private showResult(r: ExportResult): void {
    this.result = r
    this.resultStale = false
    $('stale-note').hidden = true
    const url = URL.createObjectURL(r.blob)
    const video = $<HTMLVideoElement>('result-video')
    if (video.src) URL.revokeObjectURL(video.src)
    video.src = url
    const link = $<HTMLAnchorElement>('download-link')
    link.href = url
    const slug = ($<HTMLInputElement>('title').value || 'skywave').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    link.download = `${slug || 'skywave'}.mp4`
    const mb = (r.blob.size / 1024 / 1024).toFixed(1)
    $('result-stats').textContent = `${r.width}×${r.height} · ${mb} MB · made in ${(r.ms / 1000).toFixed(1)}s${r.method === 'ffmpeg' ? ' (compatibility mode)' : ''}`
    $('result').hidden = false
    $('export-button').textContent = 'Re-create video'
    $('post-status').hidden = true
  }

  // ------------------------------------------------------------------ post

  private updateCounter(): void {
    const n = graphemes($<HTMLTextAreaElement>('post-text').value)
    const el = $('char-counter')
    el.textContent = `${n} / ${POST_LIMIT}`
    el.classList.toggle('over', n > POST_LIMIT)
  }

  private altText(): string {
    const title = $<HTMLInputElement>('title').value.trim()
    const subtitle = $<HTMLInputElement>('subtitle').value.trim()
    const head = [title, subtitle].filter(Boolean).join(' — ')
    const words = transcriptText(this.captions, this.clip.start, this.clip.start + this.clip.length)
    const body = words ? `Transcript: ${words}` : 'Audio visualisation video.'
    const alt = head ? `${head}. ${body}` : body
    return alt.length > 1000 ? alt.slice(0, 999) + '…' : alt
  }

  private async post(): Promise<void> {
    if (!this.result) return
    if (!this.auth.isUserAuthenticated()) { this.pendingPostAfterLogin = true; this.openAuth(); return }
    const status = $('post-status')
    const btn = $<HTMLButtonElement>('post-button')
    const text = $<HTMLTextAreaElement>('post-text').value.trim()
    if (graphemes(text) > POST_LIMIT) return this.postStatus(`Post text is over ${POST_LIMIT} characters.`, 'error')
    if (this.resultStale && !confirm('You changed things since creating this video. Post the older version anyway?')) return
    btn.disabled = true
    try {
      const replyUrl = $<HTMLInputElement>('reply-url').value.trim()
      const replyTo = replyUrl ? await this.bluesky.replyRefsFor(replyUrl) : undefined
      this.postStatus('Uploading video… (Bluesky then processes it for a minute or so)', 'info')
      const blob = await this.bluesky.uploadVideo(this.result.blob)
      this.postStatus('Posting…', 'info')
      const res = await this.bluesky.createPost({
        text,
        videoBlob: blob,
        videoAlt: this.altText(),
        videoAspect: { width: this.result.width, height: this.result.height },
        replyTo,
      })
      status.hidden = false
      status.className = 'status success'
      status.innerHTML = `Posted! <a href="${escapeHtml(res.url)}" target="_blank" rel="noopener">View on Bluesky →</a>`
    } catch (e: any) {
      console.error(e)
      this.postStatus(e?.message || 'Posting failed — please try again.', 'error')
    } finally {
      btn.disabled = false
    }
  }

  private postStatus(msg: string, type: 'info' | 'success' | 'error'): void {
    const el = $('post-status')
    el.hidden = false
    el.className = `status ${type}`
    el.textContent = msg
  }

  // ------------------------------------------------------------------ auth

  private openAuth(): void {
    $('auth-status').hidden = true
    $<HTMLDialogElement>('auth-dialog').showModal()
    $('handle').focus()
  }

  private async login(): Promise<void> {
    const handle = $<HTMLInputElement>('handle').value.trim().replace(/^@/, '')
    const pw = $<HTMLInputElement>('app-password').value.trim()
    const status = $('auth-status')
    const btn = $<HTMLButtonElement>('auth-submit')
    btn.disabled = true
    status.hidden = false
    status.className = 'status info'
    status.textContent = 'Connecting…'
    try {
      await this.auth.login(handle, pw, $<HTMLInputElement>('remember').checked)
      $<HTMLInputElement>('app-password').value = ''
      $<HTMLDialogElement>('auth-dialog').close()
      if (this.pendingPostAfterLogin) { this.pendingPostAfterLogin = false; this.post() }
    } catch (e: any) {
      status.className = 'status error'
      status.textContent = /invalid identifier or password/i.test(e?.message || '')
        ? 'That handle and app password didn’t match. Check both and try again.'
        : e?.message || 'Couldn’t connect.'
    } finally {
      btn.disabled = false
    }
  }

  private onAuthChange(ok: boolean, handle?: string): void {
    $('connect-button').hidden = ok
    $('logout-button').hidden = !ok
    const h = $('account-handle')
    h.hidden = !ok
    h.innerHTML = ok && handle ? `<a href="https://bsky.app/profile/${escapeHtml(handle)}" target="_blank" rel="noopener">@${escapeHtml(handle)}</a>` : ''
  }

  // ------------------------------------------------------------------ persistence

  private saveProject(): void {
    const data: ProjectData = {
      persona: this.persona,
      templateId: this.template.id,
      aspect: this.aspect,
      title: $<HTMLInputElement>('title').value,
      subtitle: $<HTMLInputElement>('subtitle').value,
      accent: this.accentOverride,
      postText: $<HTMLTextAreaElement>('post-text').value,
      captionsSrt: cuesToSrt(this.captions),
      art: this.artDataUrl,
    }
    this.storage.saveProject(data)
  }

  private restoreProject(): void {
    const d = this.storage.loadProject()
    if (!d) return
    if (d.persona === 'music' || d.persona === 'visual' || d.persona === 'podcast') this.persona = d.persona
    if (d.templateId) this.template = getTemplate(d.templateId)
    if (d.aspect && d.aspect in ASPECTS) this.aspect = d.aspect as Aspect
    this.accentOverride = d.accent ?? null
    $<HTMLInputElement>('title').value = d.title ?? ''
    $<HTMLInputElement>('subtitle').value = d.subtitle ?? ''
    $<HTMLTextAreaElement>('post-text').value = d.postText ?? ''
    if (d.captionsSrt) {
      this.captions = parseSubtitles(d.captionsSrt)
      $<HTMLTextAreaElement>('captions-srt').value = d.captionsSrt
      $('captions-count').textContent = this.captions.length ? `(${this.captions.length})` : ''
    }
    if (d.art) this.setArtFromDataUrl(d.art).catch(() => {})
    queueMicrotask(() => this.updateCounter())
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const app = new SkyWaveApp()
  // Dev-only handle for automated UI checks
  if (import.meta.env.DEV) (window as any).__skywave = app
})
