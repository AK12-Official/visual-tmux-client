// TerminalSession owns one xterm.js instance attached to one tmux session over
// a WebSocket. It is the browser half of the byte-faithful streaming contract:
// it forwards xterm's keystrokes to the hub as binary frames and writes the
// hub's binary frames verbatim into xterm. It reports the measured terminal
// size (never assumed), debounces resize reporting, and reconnects with
// bounded backoff except when the server signalled a terminal end.
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { issueTicket, AuthError, stageTerminalImage } from './api'
import { proxyFailureText } from './hostErrors'
import { getConfig } from './config'
import { copyText, readDesktopClipboardImage } from './platform'
import { isDesktop } from './desktop'
import { t } from './i18n/index'

export type ConnState = 'connecting' | 'connected' | 'reconnecting' | 'ended'

/** Notice levels mirror the toast levels; omitted means 'error'. */
export type NoticeLevel = 'error' | 'warning'

export interface TerminalHooks {
  onState: (state: ConnState, detail?: string) => void
  onNotice: (message: string, level?: NoticeLevel) => void
  /** Fires when the session produces output, throttled to roughly one call
   * per ACTIVITY_THROTTLE_MS. Drives the list's activity highlights. */
  onActivity?: () => void
}

// Dark terminal palette modeled on Visual Tmux Client's default-dark theme, matching the
// chrome tokens in style.css so the terminal reads as one surface.
const THEME = {
  background: '#0a0a0a',
  foreground: '#e5e5e5',
  cursor: '#e5e5e5',
  black: '#1a1a1a',
  brightBlack: '#525252',
  red: '#f87171',
  brightRed: '#fca5a5',
  green: '#4ade80',
  brightGreen: '#86efac',
  yellow: '#facc15',
  brightYellow: '#fde047',
  blue: '#60a5fa',
  brightBlue: '#93c5fd',
  magenta: '#c084fc',
  brightMagenta: '#d8b4fe',
  cyan: '#22d3ee',
  brightCyan: '#67e8f9',
  white: '#e5e5e5',
  brightWhite: '#ffffff',
}

export function computeReconnectDelay(
  attempt: number,
  reconnectCfg = getConfig().web.reconnect,
): number {
  const safeAttempt = Math.max(0, Number.isFinite(attempt) ? Math.floor(attempt) : 0)
  return Math.min(reconnectCfg.max_delay, reconnectCfg.initial_delay * Math.pow(2, safeAttempt))
}

export function shouldThrottleActivity(
  lastActivityAt: number,
  now: number,
  throttle = getConfig().web.activity_throttle,
): boolean {
  return now - lastActivityAt < throttle
}

export const MAX_OSC52_DECODED_BYTES = 2 * 1024 * 1024

/**
 * Parses an OSC 52 clipboard sequence body (`<selection>;<base64>`).
 * Returns decoded UTF-8 text for valid bounded write payloads, or null for
 * read queries (`?`), clears, malformed base64, or oversized payloads.
 */
export function parseOsc52WritePayload(
  data: string,
  maxDecodedBytes = MAX_OSC52_DECODED_BYTES,
): string | null {
  const sep = data.indexOf(';')
  if (sep === -1) return null
  const rawPayload = data.slice(sep + 1).replace(/\s+/g, '')
  if (!rawPayload || rawPayload === '?') return null
  const maxBase64Len = Math.ceil((maxDecodedBytes * 4) / 3) + 4
  if (rawPayload.length > maxBase64Len) return null
  if (rawPayload.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(rawPayload)) {
    return null
  }
  try {
    const binary = atob(rawPayload)
    if (binary.length > maxDecodedBytes) return null
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i)
    }
    return new TextDecoder('utf-8').decode(bytes)
  } catch {
    return null
  }
}

// Every live attachment, so a rename can reach the ones whose view is parked in
// the KeepAlive cache. A deactivated component never re-renders, so no prop can
// carry the new name to it: its terminal would keep the old one, and its next
// reconnect (a network blip is enough) would ask the hub for a session that no
// longer exists — ending the panel with "no longer exists" for a session that is
// very much alive, or, if the freed name has since been reused, attaching to an
// unrelated session.
const liveSessions = new Set<TerminalSession>()

/** renameTerminalSession retargets every live attachment currently bound to
 * `oldName` on `hostId`, including any whose view is cached rather than mounted.
 * Session names are unique per host server-side, so at most one live view is affected. */
export function renameTerminalSession(
  oldName: string,
  newName: string,
  hostId = 'local',
): void {
  for (const s of liveSessions) {
    if (s.name === oldName && s.host === hostId) s.setSession(newName)
  }
}

/** disposeTerminalSession tears down the attachment bound to `name` on `hostId`.
 * It is for a panel that has been retired (its session was killed, so nothing can ever
 * reach the view again): a KeepAlive-cached component is never unmounted, so
 * without this its xterm instance, scrollback and ResizeObserver would be
 * retained for the life of the page. */
export function disposeTerminalSession(name: string, hostId = 'local'): void {
  for (const s of [...liveSessions]) {
    if (s.name === name && s.host === hostId) s.dispose()
  }
}

/** insertIntoTerminal writes text into the session's live attachment, exactly as
 * if it had been typed, and reports whether there was one to write to. The caller
 * is expected to say so when this returns false rather than let an insertion look
 * like it worked.
 *
 * The text is inserted verbatim. It is the caller's job to make sure it carries
 * no line terminator -- an insertion must never be able to run a command on its
 * own -- and the file manager quotes a path a shell would otherwise interpret. */
export function insertIntoTerminal(name: string, text: string, hostId = 'local'): boolean {
  for (const s of liveSessions) {
    if (s.name === name && s.host === hostId) return s.insertText(text)
  }
  return false
}

declare global {
  interface Window {
    __vtcCopyTerminalSelection?: () => boolean
    __vtcSelectAllTerminal?: () => boolean
  }
}

function isMacPlatform(): boolean {
  return typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || navigator.userAgent || '')
}

function focusedLiveSession(): TerminalSession | undefined {
  if (typeof document === 'undefined') return undefined
  const activeEl = document.activeElement
  if (!activeEl) return undefined
  for (const s of liveSessions) {
    if (s.containsElement(activeEl)) return s
  }
  return undefined
}

function installDesktopSelectionBridge(): void {
  if (typeof window === 'undefined') return
  window.__vtcCopyTerminalSelection = (): boolean => {
    const s = focusedLiveSession()
    return s ? s.copySelection() : false
  }
  window.__vtcSelectAllTerminal = (): boolean => {
    const s = focusedLiveSession()
    if (!s) return false
    s.selectAll()
    return true
  }
}

export class TerminalSession {
  private static readonly encoder = new TextEncoder()
  private static readonly MAX_BACKGROUND_BUFFER_BYTES = 256 * 1024

  private term: Terminal
  private fit: FitAddon
  private ws: WebSocket | null = null
  private generation = 0
  private attempt = 0
  private ended = false
  private disposed = false
  private active = true
  private pendingChunks: Uint8Array[] = []
  private pendingBytes = 0
  private pendingOverflow = false
  private resizeTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private observer: ResizeObserver
  private lastActivityAt = 0
  private container: HTMLElement
  private session: string
  private hostId: string
  private hooks: TerminalHooks
  private osc52Disposable: { dispose: () => void } | null = null
  private imeComposing = false
  private imeBeforeInputSeq = -1
  private imeDataSentSeq = 0
  private imeTimers = new Set<ReturnType<typeof setTimeout>>()
  private imeCleanup: (() => void) | null = null
  private imagePasteCleanup: (() => void) | null = null

  constructor(
    container: HTMLElement,
    session: string,
    hooks: TerminalHooks,
    fontSize?: number,
    hostId = 'local',
  ) {
    this.container = container
    this.session = session
    this.hooks = hooks
    this.hostId = hostId
    liveSessions.add(this)
    const termCfg = getConfig().web.terminal
    const resolvedFontSize = fontSize ?? termCfg.font_size
    this.term = new Terminal({
      // The unicode API (unicode11 addon + term.unicode.activeVersion) is a
      // proposed API in xterm 6.x; accessing it throws unless this is set.
      allowProposedApi: true,
      // Disable macOS Option+drag forced selection so Shift+drag uniformly forces
      // local selection across both macOS and Linux.
      macOptionClickForcesSelection: false,
      scrollback: termCfg.scrollback,
      // WebKitGTK can resolve ui-monospace or an unavailable named font to a
      // proportional fallback before reaching the end of a font stack. xterm
      // then sizes every cell from W, leaving narrow glyphs visibly spaced out.
      // The generic family honors the system's actual fixed-width font.
      fontFamily: 'monospace',
      fontSize: resolvedFontSize,
      theme: THEME,
    })
    this.fit = new FitAddon()
    this.term.loadAddon(this.fit)
    // unicode11 gives correct wide-character (CJK/emoji) width computation,
    // preventing cursor drift. The DOM renderer is kept (not WebGL) so CJK
    // glyphs fall back to system fonts rather than rendering as blanks.
    this.term.loadAddon(new Unicode11Addon())
    this.term.unicode.activeVersion = '11'

    this.term.open(container)
    this.installUnifiedShiftSelection()
    this.installMacImePunctuationGuard()
    this.installImagePasteAndDropHandlers()

    // Input: forward every keystroke/paste verbatim as a binary frame.
    this.term.onData((data) => {
      this.imeDataSentSeq++
      this.sendBinary(data)
    })

    // Some mouse reports are not UTF-8 conformant and arrive on onBinary
    // instead of onData, where each string char is already one byte. Encoding
    // those as UTF-8 would corrupt them, so they take a latin1 path.
    this.term.onBinary((data) => {
      this.sendRawBinary(data)
    })

    // Sync OSC 52 clipboard writes from local or remote tmux/TUI apps to the
    // local system clipboard; ignore queries (?) and oversized payloads.
    this.osc52Disposable =
      this.term.parser?.registerOscHandler?.(52, (data: string) => this.handleOsc52(data)) ?? null

    // Copy: Cmd+C on macOS, Ctrl+C / Ctrl+Shift+C on non-macOS, when there is
    // an active selection. Without a selection (and always for Ctrl+C on macOS),
    // let xterm send 0x03 (SIGINT) as normal.
    this.term.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown') return true
      if (e.key.toLowerCase() !== 'c' || e.altKey) return true
      const isCopy = isMacPlatform()
        ? e.metaKey && !e.ctrlKey && !e.shiftKey
        : e.ctrlKey && !e.metaKey
      if (!isCopy) return true
      const selection = this.term.getSelection()
      if (!selection) return true
      if (e.shiftKey && typeof e.preventDefault === 'function') {
        e.preventDefault()
      }
      this.copySelection()
      return false
    })

    installDesktopSelectionBridge()

    // Container resize -> debounced fit -> term.onResize reports the new size.
    this.observer = new ResizeObserver(() => {
      if (this.resizeTimer) clearTimeout(this.resizeTimer)
      this.resizeTimer = setTimeout(() => this.refit(), getConfig().web.resize_debounce)
    })
    this.observer.observe(container)

    this.term.onResize(({ cols, rows }) => {
      this.sendResize(cols, rows)
    })

    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.handleOnline)
      window.addEventListener('offline', this.handleOffline)
    }

    this.refit()
    void this.connect()
  }

  private handleOnline = (): void => {
    if (this.disposed || this.ended) return
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return
    this.attempt = 0
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.hooks.onState('reconnecting', t('terminal.networkRestored'))
    void this.connect()
  }

  private handleOffline = (): void => {
    if (this.disposed || this.ended) return
    this.hooks.onState('reconnecting', t('terminal.networkOffline'))
  }

  refit(): void {
    if (this.disposed) return
    if (this.container && this.container.clientWidth > 0 && this.container.clientHeight > 0) {
      try {
        this.fit.fit()
      } catch {
        // transient zero-size or detachment layout glitch
      }
    }
  }

  focus(): void {
    if (!this.disposed && this.term && typeof this.term.focus === 'function') {
      this.term.focus()
    }
  }

  // Background terminals defer DOM writes into a bounded ring buffer while
  // still reporting activity, preventing noisy hidden sessions from starving
  // the active foreground terminal on the single UI thread.
  setActive(active: boolean): void {
    if (this.disposed) return
    const wasActive = this.active
    this.active = active
    if (!active || wasActive) return

    if (this.pendingChunks.length > 0) {
      if (this.pendingChunks.length === 1) {
        this.term.write(this.pendingChunks[0])
      } else {
        const merged = new Uint8Array(this.pendingBytes)
        let offset = 0
        for (const chunk of this.pendingChunks) {
          merged.set(chunk, offset)
          offset += chunk.byteLength
        }
        this.term.write(merged)
      }
      this.pendingChunks = []
      this.pendingBytes = 0
    }

    const hadOverflow = this.pendingOverflow
    this.pendingOverflow = false
    this.refit()
    if (hadOverflow) {
      const { cols, rows } = this.proposedSize()
      if (rows >= 2) {
        this.sendResize(cols, rows - 1)
      }
      this.sendResize(cols, rows)
    }
    this.focus()
  }

  private bufferBackgroundChunk(chunk: Uint8Array): void {
    if (chunk.byteLength === 0) return
    this.pendingChunks.push(chunk)
    this.pendingBytes += chunk.byteLength
    while (
      this.pendingBytes > TerminalSession.MAX_BACKGROUND_BUFFER_BYTES &&
      this.pendingChunks.length > 0
    ) {
      const dropped = this.pendingChunks.shift()!
      this.pendingBytes -= dropped.byteLength
      this.pendingOverflow = true
    }
  }

  // Live font-size change from the terminal header. The re-fit re-measures
  // the grid and reports the new dimensions, so tmux re-lays-out its content.
  setFontSize(px: number): void {
    this.term.options.fontSize = px
    this.refit()
  }

  // Follow a rename. The live attachment itself needs no action: the tmux
  // client is bound to the session, not to its name, so it keeps streaming the
  // renamed session. But every future reconnect issues a ticket and builds a ws
  // URL from this name, so leaving it stale would make each reconnect ask for a
  // session that no longer exists and answer session_not_found forever.
  setSession(name: string): void {
    this.session = name
  }

  /** The session this attachment is currently bound to. Callers that emit the
   * name upward must use this rather than a prop: a KeepAlive-cached view's
   * props are frozen at the moment it was deactivated. */
  get name(): string {
    return this.session
  }

  /** The host this attachment is currently bound to. */
  get host(): string {
    return this.hostId
  }

  private fireActivity(): void {
    if (!this.hooks.onActivity) return
    const now = Date.now()
    if (shouldThrottleActivity(this.lastActivityAt, now)) return
    this.lastActivityAt = now
    this.hooks.onActivity()
  }

  // The size reported to the hub must be the grid the user actually sees.
  // proposeDimensions() measures the container via getComputedStyle, which
  // yields NaN while the element is detached (a KeepAlive-cached terminal
  // reconnecting in the background) — negotiating NaN/0 would resize tmux to
  // a bogus geometry for every client. Fall back to xterm's live grid.
  private proposedSize(): { cols: number; rows: number } {
    try {
      const d = this.fit.proposeDimensions()
      if (d && Number.isFinite(d.cols) && Number.isFinite(d.rows)) {
        const cols = Math.floor(d.cols)
        const rows = Math.floor(d.rows)
        if (cols >= 1 && rows >= 1) {
          return { cols, rows }
        }
      }
    } catch {
      // fit addon may throw if container is detached, hidden, or zero-sized
    }
    if (this.term && Number.isFinite(this.term.cols) && Number.isFinite(this.term.rows)) {
      const cols = Math.floor(this.term.cols)
      const rows = Math.floor(this.term.rows)
      if (cols >= 1 && rows >= 1) {
        return { cols, rows }
      }
    }
    return { cols: 80, rows: 24 }
  }

  private async connect(): Promise<void> {
    if (this.disposed) return
    const gen = ++this.generation
    this.ended = false
    this.hooks.onState(this.attempt === 0 ? 'connecting' : 'reconnecting')
    try {
      const ticket = await issueTicket(this.session, this.hostId)
      if (this.disposed || gen !== this.generation) return
      const { cols, rows } = this.proposedSize()
      const proto = location.protocol === 'https:' ? 'wss' : 'ws'
      // The long-lived token never appears here: only the single-use ticket.
      const url =
        `${proto}://${location.host}/ws/${encodeURIComponent(this.hostId)}/${encodeURIComponent(this.session)}` +
        `?ticket=${encodeURIComponent(ticket)}&cols=${cols}&rows=${rows}`
      if (this.ws) {
        this.ws.onopen = null
        this.ws.onmessage = null
        this.ws.onclose = null
        this.ws.onerror = null
        try {
          this.ws.close()
        } catch {
          /* ignore */
        }
        this.ws = null
      }
      const ws = new WebSocket(url)
      ws.binaryType = 'arraybuffer'
      this.ws = ws
      ws.onopen = () => {
        if (gen !== this.generation) {
          ws.close()
          return
        }
        this.attempt = 0
        this.hooks.onState('connected')
        const { cols, rows } = this.proposedSize()
        this.sendResize(cols, rows)
      }
      ws.onmessage = (ev) => {
        if (gen !== this.generation) return
        if (typeof ev.data === 'string') {
          this.handleControl(ev.data)
        } else {
          const chunk = new Uint8Array(ev.data)
          if (this.active) {
            this.term.write(chunk)
          } else {
            this.bufferBackgroundChunk(chunk)
          }
          this.fireActivity()
        }
      }
      ws.onclose = () => {
        if (gen !== this.generation) return
        if (!this.ended && !this.disposed) {
          this.hooks.onState('reconnecting')
          this.scheduleReconnect()
        }
      }
      ws.onerror = () => {
        // onclose follows and drives reconnection
      }
    } catch (err) {
      if (this.disposed || gen !== this.generation) return
      const message = err instanceof Error ? err.message : String(err)
      if (err instanceof AuthError || message.includes('AUTH_FAILED')) {
        this.ended = true
        this.hooks.onState('ended', 'AUTH_FAILED')
        this.hooks.onNotice(t('terminal.authFailedNotice'))
        return
      }
      if (message.includes('session_not_found')) {
        // The session is gone; no retry can ever succeed. End instead of
        // retrying quietly forever (the spec forbids silent indefinite retry).
        this.ended = true
        this.hooks.onState('ended', 'session_not_found')
        this.hooks.onNotice(t('terminal.sessionNotFoundNotice', { name: this.session }))
        return
      }
      if (message.includes('host_revision_conflict')) {
        this.ended = true
        this.hooks.onState('ended', 'host_revision_conflict')
        this.hooks.onNotice(t('terminal.hostRevisionConflictNotice'))
        return
      }
      if (message.includes('host_not_found')) {
        this.ended = true
        this.hooks.onState('ended', 'host_not_found')
        this.hooks.onNotice(t('terminal.hostNotFoundNotice'))
        return
      }
      if (this.attempt === 0) {
        // A proxy failure is explained in words; it names the proxy so the user
        // can tell the proxy from the host. Reconnection still continues.
        this.hooks.onNotice(proxyFailureText(message) ?? message)
      }
      this.scheduleReconnect()
    }
  }

  private handleControl(raw: string): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return
    }
    if (!parsed || typeof parsed !== 'object') return
    const msg = parsed as { type?: unknown; message?: unknown; retryable?: unknown; code?: unknown }
    if (typeof msg.type !== 'string') return

    switch (msg.type) {
      case 'ready':
        break
      case 'exit':
        this.ended = true
        this.hooks.onState(
          'ended',
          typeof msg.code === 'number' && msg.code !== 0 ? `exit_code:${msg.code}` : undefined,
        )
        break
      case 'error': {
        const errorMsg = typeof msg.message === 'string' ? msg.message : 'Unknown server error'
        this.hooks.onNotice(errorMsg)
        if (msg.retryable === false) {
          this.ended = true
          // Carry the refusal reason so the ended overlay can explain itself.
          this.hooks.onState('ended', errorMsg)
        }
        break
      }
      case 'pong':
        break
    }
  }

  private scheduleReconnect(): void {
    if (this.ended || this.disposed) return
    const delay = computeReconnectDelay(this.attempt)
    this.attempt++
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      void this.connect()
    }, delay)
  }

  private sendBinary(data: string): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(TerminalSession.encoder.encode(data))
    }
  }

  /** isAttached reports whether there is an open socket to write to. */
  private isAttached(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN
  }

  /** insertText forwards text to the session as input. It returns false when
   * there is no live attachment, so the caller can report that instead of
   * appearing to have inserted something. */
  insertText(text: string): boolean {
    if (!this.isAttached()) return false
    this.sendBinary(text)
    return true
  }

  // Byte-per-char payloads (onBinary) must not be re-encoded as UTF-8.
  private sendRawBinary(data: string): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      const bytes = new Uint8Array(data.length)
      for (let i = 0; i < data.length; i++) bytes[i] = data.charCodeAt(i) & 0xff
      this.ws.send(bytes)
    }
  }

  private sendResize(cols: number, rows: number): void {
    if (
      Number.isInteger(cols) &&
      Number.isInteger(rows) &&
      cols >= 1 &&
      rows >= 1 &&
      this.ws &&
      this.ws.readyState === WebSocket.OPEN
    ) {
      this.ws.send(JSON.stringify({ type: 'resize', cols, rows }))
    }
  }

  containsElement(el: Element): boolean {
    return typeof this.container.contains === 'function' && this.container.contains(el)
  }

  private installUnifiedShiftSelection(): void {
    const selectionService = (
      this.term as unknown as {
        _core?: { _selectionService?: { shouldForceSelection?: (ev: MouseEvent) => boolean } }
      }
    )._core?._selectionService
    if (selectionService && typeof selectionService.shouldForceSelection === 'function') {
      selectionService.shouldForceSelection = (ev: MouseEvent) => Boolean(ev.shiftKey)
    }
  }

  private scheduleImeTimeout(fn: () => void): void {
    const timer = setTimeout(() => {
      this.imeTimers.delete(timer)
      if (!this.disposed) fn()
    }, 0)
    this.imeTimers.add(timer)
  }

  // On macOS WKWebView with Chinese IME, Shift+punctuation (e.g. `():"`) fires:
  //   keydown(Shift) -> beforeinput(insertText) -> input(insertText, composed=true) -> keydown(229)
  // xterm's _inputEvent ignores composed input once _keyDownSeen is set by Shift,
  // and keydown(229) runs after textarea.value already holds the character so
  // CompositionHelper's oldValue===newValue check drops it. Track beforeinput->input
  // without mutating textarea.value (which would trigger spurious DEL diffs).
  private installMacImePunctuationGuard(): void {
    const textarea = (this.term as unknown as { textarea?: HTMLTextAreaElement | null }).textarea
    if (!textarea || typeof textarea.addEventListener !== 'function') return

    const onCompositionStart = (): void => {
      this.imeComposing = true
      this.imeBeforeInputSeq = -1
    }
    const onCompositionEnd = (): void => {
      this.imeComposing = false
      this.imeBeforeInputSeq = -1
    }
    const onBeforeInput = (ev: Event): void => {
      if (!isMacPlatform() || this.imeComposing) return
      const inputEv = ev as InputEvent
      if (inputEv.inputType === 'insertText') {
        this.imeBeforeInputSeq = this.imeDataSentSeq
      }
    }
    const onInput = (ev: Event): void => {
      if (!isMacPlatform() || this.imeComposing) return
      const inputEv = ev as InputEvent
      if (
        inputEv.inputType === 'insertText' &&
        !inputEv.isComposing &&
        typeof inputEv.data === 'string' &&
        inputEv.data.length > 0 &&
        this.imeBeforeInputSeq >= 0 &&
        this.imeDataSentSeq === this.imeBeforeInputSeq
      ) {
        const seqBefore = this.imeBeforeInputSeq
        const committed = inputEv.data
        this.imeBeforeInputSeq = -1
        this.scheduleImeTimeout(() => {
          if (this.imeDataSentSeq === seqBefore) {
            this.sendBinary(committed)
          }
        })
      } else {
        this.imeBeforeInputSeq = -1
      }
    }

    textarea.addEventListener('compositionstart', onCompositionStart)
    textarea.addEventListener('compositionend', onCompositionEnd)
    textarea.addEventListener('beforeinput', onBeforeInput, true)
    textarea.addEventListener('input', onInput)
    this.imeCleanup = () => {
      textarea.removeEventListener('compositionstart', onCompositionStart)
      textarea.removeEventListener('compositionend', onCompositionEnd)
      textarea.removeEventListener('beforeinput', onBeforeInput, true)
      textarea.removeEventListener('input', onInput)
    }
  }

  private extractImageFromDataTransfer(dt: DataTransfer | null | undefined): Blob | null {
    if (!dt) return null
    const items = dt.items
    if (items) {
      for (let i = 0; i < items.length; i++) {
        const item = items[i]
        if (item.kind === 'file' && item.type && item.type.startsWith('image/')) {
          const file = item.getAsFile()
          if (file) return file
        }
      }
    }
    const files = dt.files
    if (files) {
      for (let i = 0; i < files.length; i++) {
        const file = files[i]
        if (file && file.type && file.type.startsWith('image/')) {
          return file
        }
      }
    }
    return null
  }

  private hasImageInDataTransfer(dt: DataTransfer | null | undefined): boolean {
    if (!dt) return false
    if (dt.items) {
      for (let i = 0; i < dt.items.length; i++) {
        const item = dt.items[i]
        if (item.kind === 'file' && item.type && item.type.startsWith('image/')) return true
      }
    }
    if (dt.files) {
      for (let i = 0; i < dt.files.length; i++) {
        const file = dt.files[i]
        if (file && file.type && file.type.startsWith('image/')) return true
      }
    }
    return false
  }

  private installImagePasteAndDropHandlers(): void {
    const el = this.container
    if (!el || typeof el.addEventListener !== 'function') return

    const onPaste = (ev: Event): void => {
      const clipEv = ev as ClipboardEvent
      const dt = clipEv.clipboardData
      const plainText = dt?.getData?.('text/plain') ?? ''
      if (plainText.length > 0) return

      const domImage = this.extractImageFromDataTransfer(dt)
      if (domImage) {
        clipEv.preventDefault?.()
        clipEv.stopPropagation?.()
        void this.uploadAndInsertImage(domImage)
        return
      }
      if (isDesktop()) {
        clipEv.preventDefault?.()
        clipEv.stopPropagation?.()
        void this.uploadDesktopClipboardImage()
      }
    }

    const onDragOver = (ev: Event): void => {
      const dragEv = ev as DragEvent
      if (this.hasImageInDataTransfer(dragEv.dataTransfer)) {
        dragEv.preventDefault?.()
      }
    }

    const onDrop = (ev: Event): void => {
      const dragEv = ev as DragEvent
      const imageFile = this.extractImageFromDataTransfer(dragEv.dataTransfer)
      if (!imageFile) return
      dragEv.preventDefault?.()
      dragEv.stopPropagation?.()
      void this.uploadAndInsertImage(imageFile)
    }

    el.addEventListener('paste', onPaste, true)
    el.addEventListener('dragover', onDragOver)
    el.addEventListener('drop', onDrop)
    this.imagePasteCleanup = () => {
      el.removeEventListener('paste', onPaste, true)
      el.removeEventListener('dragover', onDragOver)
      el.removeEventListener('drop', onDrop)
    }
  }

  private async uploadDesktopClipboardImage(): Promise<void> {
    try {
      const blob = await readDesktopClipboardImage()
      if (!blob) return
      await this.uploadAndInsertImage(blob)
    } catch (err) {
      if (this.disposed) return
      const detail = err instanceof Error ? err.message : String(err)
      this.hooks.onNotice(t('terminal.pasteImageFailedNotice', { error: detail }), 'warning')
    }
  }

  private async uploadAndInsertImage(blob: Blob): Promise<void> {
    if (this.disposed) return
    if (!this.isAttached()) {
      this.hooks.onNotice(t('terminal.noLiveTerminalNotice'), 'warning')
      return
    }
    try {
      const stagedPath = await stageTerminalImage(blob, this.hostId)
      if (this.disposed) return
      const bracketed = Boolean(
        (this.term as unknown as { modes?: { bracketedPasteMode?: boolean } }).modes?.bracketedPasteMode,
      )
      const payload = bracketed ? `\x1b[200~${stagedPath}\x1b[201~` : stagedPath
      if (!this.insertText(payload)) {
        this.hooks.onNotice(t('terminal.noLiveTerminalNotice'), 'warning')
      }
    } catch (err) {
      if (this.disposed) return
      const detail = err instanceof Error ? err.message : String(err)
      this.hooks.onNotice(t('terminal.pasteImageFailedNotice', { error: detail }), 'warning')
    }
  }

  selectAll(): void {
    this.term.selectAll()
  }

  copySelection(): boolean {
    const selection = this.term.getSelection()
    if (!selection) return false
    this.writeClipboardText(selection)
    return true
  }

  private handleOsc52(data: string): boolean {
    const text = parseOsc52WritePayload(data)
    if (text !== null) {
      this.writeClipboardText(text)
    }
    return true
  }

  private writeClipboardText(text: string): void {
    // navigator.clipboard exists only in a secure context. Served over plain
    // HTTP to anything but localhost — the documented LAN deployment — it is
    // undefined, and calling .writeText on it throws a TypeError out of
    // xterm's keydown dispatch: an uncaught error that trips main.ts's global
    // banner and aborts the rest of xterm's key handling.
    const clipboard =
      typeof navigator !== 'undefined' ? (navigator.clipboard as Clipboard | undefined) : undefined
    if (!clipboard && !isDesktop()) {
      this.hooks.onNotice(
        t('terminal.copyInsecureContextNotice'),
        'warning',
      )
      return
    }
    copyText(text).catch(() => {
      // A blocked clipboard is a degraded-but-recoverable state, not a
      // failure of the terminal itself: warn rather than error.
      this.hooks.onNotice(t('terminal.copyBlockedNotice'), 'warning')
    })
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    liveSessions.delete(this)
    this.osc52Disposable?.dispose()
    this.osc52Disposable = null
    this.imeCleanup?.()
    this.imeCleanup = null
    this.imagePasteCleanup?.()
    this.imagePasteCleanup = null
    for (const timer of this.imeTimers) clearTimeout(timer)
    this.imeTimers.clear()
    this.generation++
    this.pendingChunks = []
    this.pendingBytes = 0
    this.pendingOverflow = false
    if (this.resizeTimer) clearTimeout(this.resizeTimer)
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.observer?.disconnect()
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.handleOnline)
      window.removeEventListener('offline', this.handleOffline)
    }
    if (this.ws) {
      this.ws.onopen = null
      this.ws.onmessage = null
      this.ws.onclose = null
      this.ws.onerror = null
      try {
        this.ws.close()
      } catch {
        /* ignore */
      }
      this.ws = null
    }
    this.term.dispose()
  }
}
