import test from 'node:test'
import assert from 'node:assert/strict'
import {
  setConfig,
  resetConfigForTest,
  resolveFontSize,
  type ClientConfig,
} from './config'
import {
  computeReconnectDelay,
  disposeTerminalSession,
  insertIntoTerminal,
  parseOsc52WritePayload,
  renameTerminalSession,
  shouldThrottleActivity,
  TerminalSession,
  type TerminalHooks,
} from './terminal'
import { resetLocaleForTest, setLocale, t } from './i18n/index'

const nonDefaultConfig: ClientConfig = {
  version: 1,
  files: { enabled: true, max_file_size: 104857600 },
  web: {
    session_poll_interval: 3000,
    activity_decay: 1500,
    activity_throttle: 250,
    resize_debounce: 80,
    reconnect: {
      initial_delay: 200,
      max_delay: 1500,
    },
    terminal: {
      scrollback: 2500,
      font_size: 16,
      min_font_size: 10,
      max_font_size: 22,
    },
    notifications: {
      max_toasts: 3,
      error_lifetime: 6000,
      warning_lifetime: 4000,
      info_lifetime: 2000,
    },
  },
}

test('computeReconnectDelay honors configured initial and max delays', () => {
  setConfig(nonDefaultConfig)
  const reconnectCfg = nonDefaultConfig.web.reconnect

  assert.equal(computeReconnectDelay(0, reconnectCfg), 200)
  assert.equal(computeReconnectDelay(1, reconnectCfg), 400)
  assert.equal(computeReconnectDelay(2, reconnectCfg), 800)
  // 200 * 2^3 = 1600, capped at max_delay = 1500
  assert.equal(computeReconnectDelay(3, reconnectCfg), 1500)
  assert.equal(computeReconnectDelay(4, reconnectCfg), 1500)
})

test('shouldThrottleActivity throttles rapid calls within configured window', () => {
  const throttle = 250
  assert.equal(shouldThrottleActivity(1000, 1100, throttle), true)
  assert.equal(shouldThrottleActivity(1000, 1249, throttle), true)
  assert.equal(shouldThrottleActivity(1000, 1250, throttle), false)
  assert.equal(shouldThrottleActivity(1000, 1500, throttle), false)
})

test('resolveFontSize handles null, invalid, valid, and out-of-bounds storage', () => {
  const termCfg = nonDefaultConfig.web.terminal // min 10, max 22, default 16

  // No storage or empty string -> default font size
  assert.equal(resolveFontSize(null, termCfg), 16)
  assert.equal(resolveFontSize('', termCfg), 16)

  // Illegal storage values -> default font size
  assert.equal(resolveFontSize('invalid', termCfg), 16)
  assert.equal(resolveFontSize('NaN', termCfg), 16)

  // Valid storage values -> parsed font size
  assert.equal(resolveFontSize('14', termCfg), 14)
  assert.equal(resolveFontSize('18', termCfg), 18)

  // Below min_font_size -> clamped to min_font_size (10)
  assert.equal(resolveFontSize('4', termCfg), 10)
  assert.equal(resolveFontSize('9', termCfg), 10)

  // Above max_font_size -> clamped to max_font_size (22)
  assert.equal(resolveFontSize('25', termCfg), 22)
  assert.equal(resolveFontSize('72', termCfg), 22)
})

test('TerminalSession initializes from configuration and setFontSize triggers re-fit', () => {
  setConfig(nonDefaultConfig)

  // Mock DOM globals needed by TerminalSession
  const originalResizeObserver = globalThis.ResizeObserver
  const originalWebSocket = globalThis.WebSocket

  class MockResizeObserver {
    observe() {}
    disconnect() {}
  }
  class MockWebSocket {
    binaryType = 'blob'
    readyState = 0
    onopen: (() => void) | null = null
    onmessage: (() => void) | null = null
    onclose: (() => void) | null = null
    onerror: (() => void) | null = null
    close() {}
    send() {}
  }

  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver
  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket

  try {
    const mockContainer = {
      clientWidth: 640,
      clientHeight: 480,
    } as HTMLElement

    const hooks: TerminalHooks = {
      onState: () => {},
      onNotice: () => {},
    }

    const session = new TerminalSession(mockContainer, 's1', hooks)
    const termAny = (session as any).term
    const fitAny = (session as any).fit

    // Check configuration consumption
    assert.equal(termAny.options.scrollback, 2500)
    assert.equal(termAny.options.fontSize, 16)
    assert.equal(termAny.options.macOptionClickForcesSelection, false)

    // Verify unified Shift+drag selection forcing (and Option does not force selection)
    const selectionSvc = termAny._core._selectionService
    assert.equal(selectionSvc.shouldForceSelection({ shiftKey: true, altKey: false } as MouseEvent), true)
    assert.equal(selectionSvc.shouldForceSelection({ shiftKey: false, altKey: true } as MouseEvent), false)
    assert.equal(selectionSvc.shouldForceSelection({ shiftKey: false, altKey: false } as MouseEvent), false)

    // Verify setFontSize updates terminal option and calls fit.fit()
    const fitCallsBefore = fitAny.fitCount
    session.setFontSize(20)
    assert.equal(termAny.options.fontSize, 20)
    assert.ok(fitAny.fitCount > fitCallsBefore, 'setFontSize must trigger fit() re-fit')

    session.dispose()
  } finally {
    globalThis.ResizeObserver = originalResizeObserver
    globalThis.WebSocket = originalWebSocket
    resetConfigForTest()
  }
})

test('computeReconnectDelay handles negative, non-integer, and huge values gracefully', () => {
  setConfig(nonDefaultConfig)
  const reconnectCfg = nonDefaultConfig.web.reconnect

  // Negative attempts clamped to 0
  assert.equal(computeReconnectDelay(-1, reconnectCfg), 200)
  assert.equal(computeReconnectDelay(-100, reconnectCfg), 200)

  // Floating point attempt floored
  assert.equal(computeReconnectDelay(1.9, reconnectCfg), 400)

  // NaN floored to 0
  assert.equal(computeReconnectDelay(Number.NaN, reconnectCfg), 200)

  // Huge value capped at max_delay
  assert.equal(computeReconnectDelay(1000, reconnectCfg), 1500)
})

test('TerminalSession refit handles zero-dimension containers gracefully and exposes focus', () => {
  setConfig(nonDefaultConfig)

  const originalResizeObserver = globalThis.ResizeObserver
  const originalWebSocket = globalThis.WebSocket

  class MockResizeObserver {
    observe() {}
    disconnect() {}
  }
  class MockWebSocket {
    binaryType = 'blob'
    readyState = 0
    onopen: (() => void) | null = null
    onmessage: (() => void) | null = null
    onclose: (() => void) | null = null
    onerror: (() => void) | null = null
    close() {}
    send() {}
  }

  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver
  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket

  try {
    const zeroContainer = {
      clientWidth: 0,
      clientHeight: 0,
    } as HTMLElement

    const hooks: TerminalHooks = {
      onState: () => {},
      onNotice: () => {},
    }

    const session = new TerminalSession(zeroContainer, 's-zero', hooks)
    const fitAny = (session as any).fit

    const fitCallsBefore = fitAny.fitCount
    // Calling refit on zero-sized container must be a no-op and not call fit()
    session.refit()
    assert.equal(fitAny.fitCount, fitCallsBefore, 'refit on 0x0 container must not trigger fit()')

    // focus() must execute without throwing
    assert.doesNotThrow(() => session.focus())

    session.dispose()
  } finally {
    globalThis.ResizeObserver = originalResizeObserver
    globalThis.WebSocket = originalWebSocket
    resetConfigForTest()
  }
})

test('TerminalSession registers online/offline listeners and cleans them up on dispose', () => {
  setConfig(nonDefaultConfig)

  const originalResizeObserver = globalThis.ResizeObserver
  const originalWebSocket = globalThis.WebSocket
  const originalWindow = (globalThis as any).window

  class MockResizeObserver {
    observe() {}
    disconnect() {}
  }
  class MockWebSocket {
    binaryType = 'blob'
    readyState = 0
    onopen: (() => void) | null = null
    onmessage: (() => void) | null = null
    onclose: (() => void) | null = null
    onerror: (() => void) | null = null
    close() {}
    send() {}
  }

  const listeners: Record<string, Function[]> = {}
  const mockWindow = {
    addEventListener: (event: string, fn: Function) => {
      listeners[event] = listeners[event] ?? []
      listeners[event].push(fn)
    },
    removeEventListener: (event: string, fn: Function) => {
      if (listeners[event]) {
        listeners[event] = listeners[event].filter((cb) => cb !== fn)
      }
    },
  }

  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver
  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket
  ;(globalThis as any).window = mockWindow

  try {
    const mockContainer = { clientWidth: 400, clientHeight: 300 } as HTMLElement
    const states: string[] = []
    const hooks: TerminalHooks = {
      onState: (s) => states.push(s),
      onNotice: () => {},
    }

    const session = new TerminalSession(mockContainer, 's-net', hooks)
    assert.ok(listeners['online']?.length === 1, 'online listener must be registered')
    assert.ok(listeners['offline']?.length === 1, 'offline listener must be registered')

    // Trigger offline event
    listeners['offline'][0]()
    assert.ok(states.includes('reconnecting'))

    // Trigger online event -> triggers immediate reconnect
    listeners['online'][0]()

    session.dispose()
    assert.equal(listeners['online']?.length, 0, 'online listener must be removed on dispose')
    assert.equal(listeners['offline']?.length, 0, 'offline listener must be removed on dispose')
  } finally {
    globalThis.ResizeObserver = originalResizeObserver
    globalThis.WebSocket = originalWebSocket
    ;(globalThis as any).window = originalWindow
    resetConfigForTest()
  }
})

test('attaching same-named sessions on two hosts targets the selected host', async () => {
  setConfig(nonDefaultConfig)

  const originalResizeObserver = globalThis.ResizeObserver
  const originalWebSocket = globalThis.WebSocket
  const originalLocation = globalThis.location
  const originalFetch = globalThis.fetch
  const originalLocalStorage = globalThis.localStorage

  const store = new Map<string, string>()
  store.set('vtc:token', 'test-token')
  globalThis.localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, val: string) => store.set(key, val),
    removeItem: (key: string) => store.delete(key),
    clear: () => store.clear(),
  } as any

  const openedSockets: { url: string }[] = []

  class MockResizeObserver {
    observe() {}
    disconnect() {}
  }
  class MockWebSocket {
    static OPEN = 1
    static CONNECTING = 0
    static CLOSING = 2
    static CLOSED = 3
    binaryType = 'blob'
    readyState = 1
    onopen: (() => void) | null = null
    onmessage: ((ev: any) => void) | null = null
    onclose: (() => void) | null = null
    onerror: (() => void) | null = null
    url: string
    sent: any[] = []
    constructor(url: string) {
      this.url = url
      openedSockets.push({ url })
      setTimeout(() => {
        if (this.onopen) this.onopen()
      }, 0)
    }
    close() {}
    send(data: any) {
      this.sent.push(data)
    }
  }

  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver
  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket
  globalThis.location = { protocol: 'http:', host: 'localhost:8080' } as any

  const ticketsIssued: { session: string; hostId: string }[] = []
  globalThis.fetch = async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    ticketsIssued.push({ session: body.session, hostId: body.hostId })
    return new Response(JSON.stringify({ ticket: `ticket-for-${body.hostId}-${body.session}` }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  try {
    const mockContainerA = { clientWidth: 640, clientHeight: 480 } as HTMLElement
    const mockContainerB = { clientWidth: 640, clientHeight: 480 } as HTMLElement
    const hooksA: TerminalHooks = { onState: () => {}, onNotice: () => {} }
    const hooksB: TerminalHooks = { onState: () => {}, onNotice: () => {} }

    // Create session "dev" on host "host-a" and session "dev" on host "host-b"
    const sessionA = new TerminalSession(mockContainerA, 'dev', hooksA, 16, 'host-a')
    const sessionB = new TerminalSession(mockContainerB, 'dev', hooksB, 16, 'host-b')

    assert.equal(sessionA.host, 'host-a')
    assert.equal(sessionB.host, 'host-b')
    assert.equal(sessionA.name, 'dev')
    assert.equal(sessionB.name, 'dev')

    // Wait for async ticket issue and WebSocket connection
    await new Promise((r) => setTimeout(r, 20))

    assert.equal(ticketsIssued.length, 2)
    assert.deepEqual(ticketsIssued[0], { session: 'dev', hostId: 'host-a' })
    assert.deepEqual(ticketsIssued[1], { session: 'dev', hostId: 'host-b' })

    assert.equal(openedSockets.length, 2)
    assert.ok(openedSockets[0].url.includes('/ws/host-a/dev?ticket=ticket-for-host-a-dev'))
    assert.ok(openedSockets[1].url.includes('/ws/host-b/dev?ticket=ticket-for-host-b-dev'))

    // Test text insertion targeted by hostId
    assert.equal(insertIntoTerminal('dev', 'echo hello-a\n', 'host-a'), true)
    assert.equal(insertIntoTerminal('dev', 'echo hello-b\n', 'host-b'), true)
    assert.equal(insertIntoTerminal('dev', 'echo hello-c\n', 'non-existent-host'), false)

    // Test rename session targeted by hostId
    renameTerminalSession('dev', 'renamed-dev', 'host-a')
    assert.equal(sessionA.name, 'renamed-dev')
    assert.equal(sessionB.name, 'dev') // host-b's dev must NOT be renamed

    // Test disposal targeted by hostId
    disposeTerminalSession('renamed-dev', 'host-a')
    assert.equal((sessionA as any).disposed, true)
    assert.equal((sessionB as any).disposed, false)

    sessionB.dispose()
  } finally {
    globalThis.ResizeObserver = originalResizeObserver
    globalThis.WebSocket = originalWebSocket
    globalThis.location = originalLocation
    globalThis.fetch = originalFetch
    globalThis.localStorage = originalLocalStorage
    resetConfigForTest()
  }
})

test("output on host A's dev never triggers activity on host B's same-named session", async () => {
  setConfig(nonDefaultConfig)

  const originalResizeObserver = globalThis.ResizeObserver
  const originalWebSocket = globalThis.WebSocket
  const originalLocation = globalThis.location
  const originalFetch = globalThis.fetch
  const originalLocalStorage = globalThis.localStorage

  const store = new Map<string, string>()
  store.set('vtc:token', 'test-token')
  globalThis.localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, val: string) => store.set(key, val),
    removeItem: (key: string) => store.delete(key),
    clear: () => store.clear(),
  } as any

  let socketA: any = null
  let socketB: any = null

  class MockResizeObserver {
    observe() {}
    disconnect() {}
  }
  class MockWebSocket {
    static OPEN = 1
    static CONNECTING = 0
    static CLOSING = 2
    static CLOSED = 3
    binaryType = 'blob'
    readyState = 1
    onopen: (() => void) | null = null
    onmessage: ((ev: any) => void) | null = null
    onclose: (() => void) | null = null
    onerror: (() => void) | null = null
    url: string
    constructor(url: string) {
      this.url = url
      if (url.includes('/ws/host-a/')) socketA = this
      if (url.includes('/ws/host-b/')) socketB = this
      setTimeout(() => {
        if (this.onopen) this.onopen()
      }, 0)
    }
    close() {}
    send() {}
  }

  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver
  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket
  globalThis.location = { protocol: 'http:', host: 'localhost:8080' } as any
  globalThis.fetch = async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    return new Response(JSON.stringify({ ticket: `ticket-${body.hostId}-${body.session}` }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  try {
    const mockContainerA = { clientWidth: 640, clientHeight: 480 } as HTMLElement
    const mockContainerB = { clientWidth: 640, clientHeight: 480 } as HTMLElement
    let activityCountA = 0
    let activityCountB = 0

    const hooksA: TerminalHooks = {
      onState: () => {},
      onNotice: () => {},
      onActivity: () => {
        activityCountA++
      },
    }
    const hooksB: TerminalHooks = {
      onState: () => {},
      onNotice: () => {},
      onActivity: () => {
        activityCountB++
      },
    }

    const sessionA = new TerminalSession(mockContainerA, 'dev', hooksA, 16, 'host-a')
    const sessionB = new TerminalSession(mockContainerB, 'dev', hooksB, 16, 'host-b')

    await new Promise((r) => setTimeout(r, 20))
    assert.ok(socketA !== null, 'socketA should be connected')
    assert.ok(socketB !== null, 'socketB should be connected')

    // Simulate binary output arriving from host-a's tmux session
    const payloadA = new Uint8Array([104, 101, 108, 108, 111]).buffer
    socketA.onmessage({ data: payloadA })

    // Verify activity fired ONLY for host-a, not host-b
    assert.equal(activityCountA, 1)
    assert.equal(activityCountB, 0)

    sessionA.dispose()
    sessionB.dispose()
  } finally {
    globalThis.ResizeObserver = originalResizeObserver
    globalThis.WebSocket = originalWebSocket
    globalThis.location = originalLocation
    globalThis.fetch = originalFetch
    globalThis.localStorage = originalLocalStorage
    resetConfigForTest()
  }
})

test('TerminalSession ends reconnection when host revision conflict occurs', async () => {
  resetLocaleForTest('en')
  setConfig(nonDefaultConfig)

  const originalResizeObserver = globalThis.ResizeObserver
  const originalWebSocket = globalThis.WebSocket
  const originalLocation = globalThis.location
  const originalFetch = globalThis.fetch
  const originalLocalStorage = globalThis.localStorage

  class MockResizeObserver {
    observe() {}
    disconnect() {}
  }

  class MockWebSocket {
    static OPEN = 1
    static CONNECTING = 0
    static CLOSING = 2
    static CLOSED = 3
    binaryType = 'blob'
    readyState = 1
    onopen: (() => void) | null = null
    onmessage: ((ev: any) => void) | null = null
    onclose: (() => void) | null = null
    onerror: (() => void) | null = null
    url: string
    constructor(url: string) {
      this.url = url
    }
    close() {}
    send() {}
  }

  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver
  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket
  globalThis.location = { protocol: 'http:', host: 'localhost:8080' } as any

  const store = new Map<string, string>()
  store.set('visual-tmux-client-token', 'test-token')
  globalThis.localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, val: string) => store.set(key, val),
    removeItem: (key: string) => store.delete(key),
    clear: () => store.clear(),
  } as any

  globalThis.fetch = async (): Promise<Response> => {
    return new Response(JSON.stringify({ error: 'host_revision_conflict' }), {
      status: 409,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  const states: string[] = []
  const notices: string[] = []
  const hooks: TerminalHooks = {
    onState: (state) => states.push(state),
    onNotice: (notice) => notices.push(notice),
  }

  const session = new TerminalSession({ clientWidth: 640, clientHeight: 480 } as HTMLElement, 'main', hooks, 16, 'remote-1')

  try {
    await new Promise((r) => setTimeout(r, 40))

    assert.ok(states.includes('ended'), 'session should transition to ended')
    assert.ok(notices.some((n) => n.includes('Host configuration changed')), 'notice should report host configuration change')
  } finally {
    session.dispose()
    globalThis.ResizeObserver = originalResizeObserver
    globalThis.WebSocket = originalWebSocket
    globalThis.location = originalLocation
    globalThis.fetch = originalFetch
    globalThis.localStorage = originalLocalStorage
    resetConfigForTest()
  }
})

test('I18N-R4-03: terminal exit control message passes exit_code and clipboard notice localizes', async () => {
  setConfig(nonDefaultConfig)
  const originalResizeObserver = globalThis.ResizeObserver
  const originalWebSocket = globalThis.WebSocket
  const originalLocation = globalThis.location
  const originalFetch = globalThis.fetch
  const originalNavigator = globalThis.navigator

  class MockResizeObserver {
    observe() {}
    disconnect() {}
  }
  class MockWebSocket {
    binaryType = 'arraybuffer'
    send() {}
    close() {}
  }

  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver
  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket
  globalThis.location = { protocol: 'http:', host: 'localhost:8080' } as any
  globalThis.fetch = async (): Promise<Response> => {
    return new Response(JSON.stringify({ ticket: 'dummy-ticket' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  const endedDetails: (string | undefined)[] = []
  const notices: { msg: string; level?: string }[] = []
  const hooks: TerminalHooks = {
    onState: (state, detail) => {
      if (state === 'ended') endedDetails.push(detail)
    },
    onNotice: (msg, level) => notices.push({ msg, level }),
  }

  const session = new TerminalSession({ clientWidth: 640, clientHeight: 480 } as HTMLElement, 'main', hooks, 16, 'local')

  try {
    // 1. Exit with non-zero code produces exit_code:1
    ;(session as any).handleControl(JSON.stringify({ type: 'exit', code: 1 }))
    assert.equal(endedDetails.length, 1)
    assert.equal(endedDetails[0], 'exit_code:1')

    // 2. Exit with zero code produces undefined detail
    ;(session as any).ended = false
    ;(session as any).handleControl(JSON.stringify({ type: 'exit', code: 0 }))
    assert.equal(endedDetails.length, 2)
    assert.equal(endedDetails[1], undefined)

    // 3. Clipboard copy notice localization in English and Chinese via real keyHandler
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { platform: 'Linux x86_64' },
    })
    ;(session as any).term.getSelection = () => 'selected-text'

    const keyHandler = (session as any).term.customKeyHandler as (e: KeyboardEvent) => boolean
    assert.equal(typeof keyHandler, 'function')

    resetLocaleForTest('en')
    notices.length = 0
    assert.equal(
      keyHandler({ type: 'keydown', key: 'c', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false } as KeyboardEvent),
      false,
    )
    assert.equal(notices[0].msg, 'Copy failed: the browser exposes no clipboard outside a secure context (HTTPS or localhost).')

    resetLocaleForTest('zh-CN')
    notices.length = 0
    assert.equal(
      keyHandler({ type: 'keydown', key: 'c', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false } as KeyboardEvent),
      false,
    )
    assert.equal(notices[0].msg, '复制失败：浏览器在非安全上下文（HTTPS 或 localhost 以外）未暴露剪贴板。')

    // On macOS: Ctrl+C always passes through (SIGINT) even with selection; Cmd+C copies.
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { platform: 'MacIntel', clipboard: { writeText: async () => {} } },
    })
    assert.equal(
      keyHandler({ type: 'keydown', key: 'c', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false } as KeyboardEvent),
      true,
    )
    assert.equal(
      keyHandler({ type: 'keydown', key: 'c', ctrlKey: false, metaKey: true, shiftKey: false, altKey: false } as KeyboardEvent),
      false,
    )

    // On non-macOS: Ctrl+Shift+C with selection copies and calls preventDefault.
    let prevented = false
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { platform: 'Linux x86_64', clipboard: { writeText: async () => {} } },
    })
    assert.equal(
      keyHandler({
        type: 'keydown',
        key: 'C',
        ctrlKey: true,
        metaKey: false,
        shiftKey: true,
        altKey: false,
        preventDefault: () => {
          prevented = true
        },
      } as unknown as KeyboardEvent),
      false,
    )
    assert.equal(prevented, true)
  } finally {
    session.dispose()
    globalThis.ResizeObserver = originalResizeObserver
    globalThis.WebSocket = originalWebSocket
    globalThis.location = originalLocation
    globalThis.fetch = originalFetch
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: originalNavigator,
    })
    resetLocaleForTest('en')
    resetConfigForTest()
  }
})

test('TerminalSession buffers background frames, preserves activity, and flushes/repaints on activation', async () => {
  setConfig(nonDefaultConfig)
  const originalResizeObserver = globalThis.ResizeObserver
  const originalWebSocket = globalThis.WebSocket
  const originalLocation = globalThis.location
  const originalFetch = globalThis.fetch

  class MockResizeObserver {
    observe() {}
    disconnect() {}
  }

  let activeWs: any = null
  const sentMessages: any[] = []
  class MockWebSocket {
    static OPEN = 1
    binaryType = 'arraybuffer'
    readyState = 1
    onopen: (() => void) | null = null
    onmessage: ((ev: { data: any }) => void) | null = null
    onclose: (() => void) | null = null
    onerror: (() => void) | null = null
    constructor() {
      activeWs = this
      queueMicrotask(() => this.onopen?.())
    }
    close() {
      this.readyState = 3
    }
    send(data: any) {
      sentMessages.push(data)
    }
  }

  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver
  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket
  globalThis.location = { protocol: 'http:', host: 'localhost:7690' } as Location
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ ticket: 'tk-bg' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })

  let activityCount = 0
  const session = new TerminalSession(
    { clientWidth: 640, clientHeight: 480 } as HTMLElement,
    'bg-test',
    {
      onState: () => {},
      onNotice: () => {},
      onActivity: () => {
        activityCount++
      },
    },
    16,
    'local',
  )

  try {
    await new Promise((r) => setTimeout(r, 20))
    assert.ok(activeWs, 'WebSocket should be connected')

    const termAny = (session as any).term
    const writes: Uint8Array[] = []
    termAny.write = (data: Uint8Array) => {
      writes.push(data)
    }
    let focusCount = 0
    termAny.focus = () => {
      focusCount++
    }

    // Background mode: binary frames must NOT call term.write immediately, but MUST fire onActivity
    session.setActive(false)
    const msg1 = new TextEncoder().encode('hello ')
    const msg2 = new TextEncoder().encode('world')
    activeWs.onmessage?.({ data: msg1.buffer })
    activeWs.onmessage?.({ data: msg2.buffer })

    assert.equal(writes.length, 0, 'background terminal must defer term.write calls')
    assert.ok(activityCount >= 1, 'background terminal must still report activity')

    // Re-activating flushes buffered bytes in one write and focuses
    session.setActive(true)
    assert.equal(writes.length, 1, 'activation should flush merged buffered chunks')
    assert.equal(new TextDecoder().decode(writes[0]), 'hello world')
    assert.equal(focusCount, 1, 'activation should focus terminal')

    // Overflow test: send > 256 KiB while backgrounded
    writes.length = 0
    sentMessages.length = 0
    session.setActive(false)
    const bigChunk = new Uint8Array(100 * 1024).fill(65)
    for (let i = 0; i < 4; i++) {
      activeWs.onmessage?.({ data: bigChunk.buffer })
    }
    assert.equal(writes.length, 0, 'overflowing background terminal must not write while hidden')

    session.setActive(true)
    assert.equal(writes.length, 1, 'flushes bounded tail after overflow')
    assert.ok(writes[0].byteLength <= 256 * 1024, 'buffered flush must stay within 256 KiB cap')
    const resizeMsgs = sentMessages.filter((m) => typeof m === 'string' && m.includes('"type":"resize"'))
    assert.ok(resizeMsgs.length >= 2, 'overflow activation should trigger a resize repaint cycle')
  } finally {
    session.dispose()
    globalThis.ResizeObserver = originalResizeObserver
    globalThis.WebSocket = originalWebSocket
    globalThis.location = originalLocation
    globalThis.fetch = originalFetch
    resetConfigForTest()
  }
})

test('desktop selection bridge copies and selects all only when terminal container is focused', async () => {
  setConfig(nonDefaultConfig)
  const originalResizeObserver = globalThis.ResizeObserver
  const originalWebSocket = globalThis.WebSocket
  const originalLocation = globalThis.location
  const originalFetch = globalThis.fetch
  const originalWindow = globalThis.window
  const originalDocument = globalThis.document
  const originalNavigator = globalThis.navigator

  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  } as any
  globalThis.WebSocket = class {
    static OPEN = 1
    readyState = 1
    close() {}
    send() {}
  } as any
  globalThis.location = { protocol: 'http:', host: '127.0.0.1:7690' } as any
  globalThis.fetch = (async () => ({
    ok: true,
    json: async () => ({ ticket: 't1' }),
  })) as any

  const fakeTextarea = {} as Element
  const fakeOtherInput = {} as Element
  let activeEl: Element | null = fakeTextarea
  const copiedTexts: string[] = []

  globalThis.window = {
    addEventListener() {},
    removeEventListener() {},
  } as any
  globalThis.document = {
    get activeElement() {
      return activeEl
    },
  } as any
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      platform: 'MacIntel',
      clipboard: {
        writeText: async (text: string) => {
          copiedTexts.push(text)
        },
      },
    },
  })

  const mockContainer = {
    clientWidth: 640,
    clientHeight: 480,
    contains: (el: Element) => el === fakeTextarea,
  } as unknown as HTMLElement

  const session = new TerminalSession(mockContainer, 's1', {
    onState: () => {},
    onNotice: () => {},
  })

  try {
    const termAny = (session as any).term
    let currentSel = '中文终端输出'
    termAny.getSelection = () => currentSel

    // Terminal focused with selection: copy returns true and copies text
    assert.equal(globalThis.window.__vtcCopyTerminalSelection?.(), true)
    assert.deepEqual(copiedTexts, ['中文终端输出'])

    // Terminal focused with empty selection: copy returns false
    currentSel = ''
    assert.equal(globalThis.window.__vtcCopyTerminalSelection?.(), false)

    // Terminal focused: selectAll returns true and invokes term.selectAll()
    termAny.selectAllCalled = false
    assert.equal(globalThis.window.__vtcSelectAllTerminal?.(), true)
    assert.equal(termAny.selectAllCalled, true)

    // Non-terminal input focused: both return false so native responder handles them
    activeEl = fakeOtherInput
    currentSel = 'stale-terminal-selection'
    termAny.selectAllCalled = false
    assert.equal(globalThis.window.__vtcCopyTerminalSelection?.(), false)
    assert.equal(globalThis.window.__vtcSelectAllTerminal?.(), false)
    assert.equal(termAny.selectAllCalled, false)
  } finally {
    session.dispose()
    globalThis.ResizeObserver = originalResizeObserver
    globalThis.WebSocket = originalWebSocket
    globalThis.location = originalLocation
    globalThis.fetch = originalFetch
    globalThis.window = originalWindow
    globalThis.document = originalDocument
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: originalNavigator,
    })
    resetConfigForTest()
  }
})

test('parseOsc52WritePayload decodes UTF-8 and rejects queries, malformed, and oversized payloads', () => {
  const utf8B64 = Buffer.from('远程终端内容 🎉', 'utf8').toString('base64')
  assert.equal(parseOsc52WritePayload(`c;${utf8B64}`), '远程终端内容 🎉')
  assert.equal(parseOsc52WritePayload(`;${utf8B64}`), '远程终端内容 🎉')

  // Read queries, clears, and malformed payloads return null
  assert.equal(parseOsc52WritePayload('c;?'), null)
  assert.equal(parseOsc52WritePayload('c;'), null)
  assert.equal(parseOsc52WritePayload('no-semicolon'), null)
  assert.equal(parseOsc52WritePayload('c;!!!not-base64!!!'), null)

  // Oversized payloads are rejected against the byte cap
  const oversized = Buffer.alloc(100, 'a').toString('base64')
  assert.equal(parseOsc52WritePayload(`c;${oversized}`, 64), null)
})

test('TerminalSession handles OSC 52 clipboard writes, ignores queries, and warns on failure', async () => {
  setConfig(nonDefaultConfig)
  const originalResizeObserver = globalThis.ResizeObserver
  const originalWebSocket = globalThis.WebSocket
  const originalLocation = globalThis.location
  const originalFetch = globalThis.fetch
  const originalNavigator = globalThis.navigator

  class MockResizeObserver {
    observe() {}
    disconnect() {}
  }
  class MockWebSocket {
    binaryType = 'blob'
    readyState = 0
    close() {}
    send() {}
  }

  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver
  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket
  globalThis.location = { protocol: 'http:', host: 'localhost:8080' } as Location
  globalThis.fetch = (async () => ({
    ok: true,
    status: 200,
    json: async () => ({ ticket: 't-osc' }),
  })) as unknown as typeof fetch

  const copiedTexts: string[] = []
  let shouldRejectWrite = false
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      platform: 'MacIntel',
      clipboard: {
        writeText: async (text: string) => {
          if (shouldRejectWrite) throw new Error('denied')
          copiedTexts.push(text)
        },
      },
    },
  })

  const notices: Array<{ msg: string; level?: string }> = []
  const mockContainer = { clientWidth: 640, clientHeight: 480 } as HTMLElement
  const session = new TerminalSession(
    mockContainer,
    's1',
    {
      onState: () => {},
      onNotice: (msg, level) => notices.push({ msg, level }),
    },
    undefined,
    'remote-1',
  )

  try {
    const termAny = (session as any).term
    const osc52 = termAny._oscHandlers.get(52) as (data: string) => boolean
    assert.equal(typeof osc52, 'function')

    const b64 = Buffer.from('remote copy 中文', 'utf8').toString('base64')
    assert.equal(osc52(`c;${b64}`), true)
    await Promise.resolve()
    assert.deepEqual(copiedTexts, ['remote copy 中文'])

    // Query must not write to clipboard
    assert.equal(osc52('c;?'), true)
    await Promise.resolve()
    assert.deepEqual(copiedTexts, ['remote copy 中文'])

    // Clipboard failure emits warning notice
    shouldRejectWrite = true
    resetLocaleForTest('en')
    assert.equal(osc52(`c;${b64}`), true)
    await new Promise((r) => setTimeout(r, 0))
    assert.equal(notices.length, 1)
    assert.equal(notices[0].level, 'warning')
    assert.match(notices[0].msg, /Copy failed/)
  } finally {
    session.dispose()
    globalThis.ResizeObserver = originalResizeObserver
    globalThis.WebSocket = originalWebSocket
    globalThis.location = originalLocation
    globalThis.fetch = originalFetch
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: originalNavigator,
    })
    resetConfigForTest()
  }
})

test('TerminalSession macOS Chinese IME guard commits first-press punctuation without duplicating xterm or CJK composition', async () => {
  setConfig(nonDefaultConfig)
  const originalResizeObserver = globalThis.ResizeObserver
  const originalWebSocket = globalThis.WebSocket
  const originalLocation = globalThis.location
  const originalFetch = globalThis.fetch
  const originalNavigator = globalThis.navigator

  const sentFrames: string[] = []
  const decoder = new TextDecoder()

  class MockResizeObserver {
    observe() {}
    disconnect() {}
  }
  class MockWebSocket {
    static OPEN = 1
    binaryType = 'blob'
    readyState = 1
    onopen: (() => void) | null = null
    close() {}
    send(data: unknown) {
      if (data instanceof Uint8Array) {
        sentFrames.push(decoder.decode(data))
      }
    }
  }

  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver
  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket
  globalThis.location = { protocol: 'http:', host: 'localhost:8080' } as Location
  globalThis.fetch = (async () => ({
    ok: true,
    status: 200,
    json: async () => ({ ticket: 't-ime' }),
  })) as unknown as typeof fetch

  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { platform: 'MacIntel' },
  })

  // Minimal EventTarget-backed textarea stub
  const listeners = new Map<string, Array<(ev: any) => void>>()
  const fakeTextarea = {
    value: '',
    addEventListener(type: string, fn: (ev: any) => void) {
      const list = listeners.get(type) ?? []
      list.push(fn)
      listeners.set(type, list)
    },
    removeEventListener(type: string, fn: (ev: any) => void) {
      const list = listeners.get(type) ?? []
      listeners.set(
        type,
        list.filter((item) => item !== fn),
      )
    },
    dispatch(type: string, ev: any) {
      for (const fn of listeners.get(type) ?? []) fn(ev)
    },
  }

  const mockContainer = {
    clientWidth: 640,
    clientHeight: 480,
    ownerDocument: {
      createElement: () => fakeTextarea,
    },
  } as unknown as HTMLElement

  const session = new TerminalSession(mockContainer, 's1', {
    onState: () => {},
    onNotice: () => {},
  })
  // Wait for async connect() so ws is open
  await new Promise((r) => setTimeout(r, 0))

  try {
    const termAny = (session as any).term
    const emitXtermData = (d: string) => {
      for (const fn of termAny._dataListeners) fn(d)
    }

    // (a) Real macOS WKWebView Chinese IME punctuation trace:
    //     keydown(Shift) -> beforeinput(insertText) -> input(insertText, composed=true) -> keydown(229)
    //     where xterm drops the 1st press; guard sends once without clearing textarea.value.
    for (const ch of ['（', '）', '：', '“']) {
      fakeTextarea.dispatch('keydown', { keyCode: 16, shiftKey: true })
      fakeTextarea.dispatch('beforeinput', { inputType: 'insertText', data: ch, isComposing: false })
      fakeTextarea.value += ch
      fakeTextarea.dispatch('input', { inputType: 'insertText', data: ch, isComposing: false, composed: true })
      fakeTextarea.dispatch('keydown', { keyCode: 229, shiftKey: true })
      fakeTextarea.dispatch('keyup', { keyCode: 57, shiftKey: true })
      await new Promise((r) => setTimeout(r, 0))
    }
    assert.deepEqual(sentFrames, ['（', '）', '：', '“'])
    assert.equal(fakeTextarea.value, '（）：“')

    // (b) Press 2 when xterm's capture input listener emits via onData -> guard does NOT duplicate
    sentFrames.length = 0
    fakeTextarea.dispatch('beforeinput', { inputType: 'insertText', data: '）', isComposing: false })
    emitXtermData('）')
    fakeTextarea.value += '）'
    fakeTextarea.dispatch('input', { inputType: 'insertText', data: '）', isComposing: false, composed: true })
    fakeTextarea.dispatch('keydown', { keyCode: 229, shiftKey: true })
    await new Promise((r) => setTimeout(r, 0))
    assert.deepEqual(sentFrames, ['）'])

    // (c) Normal CJK composition does not duplicate
    sentFrames.length = 0
    fakeTextarea.dispatch('compositionstart', {})
    fakeTextarea.dispatch('beforeinput', { inputType: 'insertFromComposition', data: '你好', isComposing: true })
    fakeTextarea.value = '你好'
    fakeTextarea.dispatch('input', { inputType: 'insertFromComposition', data: '你好', isComposing: true })
    fakeTextarea.dispatch('compositionend', {})
    emitXtermData('你好')
    await new Promise((r) => setTimeout(r, 0))
    assert.deepEqual(sentFrames, ['你好'])

    // (d) Non-macOS platform is unaffected
    sentFrames.length = 0
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { platform: 'Linux x86_64' },
    })
    fakeTextarea.dispatch('beforeinput', { inputType: 'insertText', data: '(', isComposing: false })
    fakeTextarea.value += '('
    fakeTextarea.dispatch('input', { inputType: 'insertText', data: '(', isComposing: false })
    await new Promise((r) => setTimeout(r, 0))
    assert.deepEqual(sentFrames, [])
  } finally {
    session.dispose()
    assert.equal((listeners.get('beforeinput') ?? []).length, 0)
    assert.equal((listeners.get('input') ?? []).length, 0)
    globalThis.ResizeObserver = originalResizeObserver
    globalThis.WebSocket = originalWebSocket
    globalThis.location = originalLocation
    globalThis.fetch = originalFetch
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: originalNavigator,
    })
    resetConfigForTest()
  }
})

test('TerminalSession image paste and drop stage image to target host and insert path', async () => {
  setConfig(nonDefaultConfig)
  const originalResizeObserver = globalThis.ResizeObserver
  const originalWebSocket = globalThis.WebSocket
  const originalLocation = globalThis.location
  const originalFetch = globalThis.fetch

  const sentFrames: string[] = []
  const decoder = new TextDecoder()

  class MockResizeObserver {
    observe() {}
    disconnect() {}
  }
  class MockWebSocket {
    static OPEN = 1
    binaryType = 'blob'
    readyState = 1
    onopen: (() => void) | null = null
    close() {}
    send(data: unknown) {
      if (data instanceof Uint8Array) {
        sentFrames.push(decoder.decode(data))
      }
    }
  }

  let uploadCalls = 0
  let failUpload = false
  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver
  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket
  globalThis.location = { protocol: 'http:', host: 'localhost:8080' } as Location
  globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    const s = String(url)
    if (s.includes('/api/ws-ticket')) {
      return new Response(JSON.stringify({ ticket: 't-img' }), { status: 200 })
    }
    if (s === '/api/hosts/remote-ssh/terminal-paste-image') {
      uploadCalls++
      assert.equal(init?.method, 'POST')
      if (failUpload) {
        return new Response('image_too_large', { status: 413 })
      }
      return new Response(JSON.stringify({ path: '/tmp/vtc-paste-abc123.png' }), { status: 201 })
    }
    return new Response('not found', { status: 404 })
  }) as unknown as typeof fetch

  const containerListeners = new Map<string, Array<(ev: any) => void>>()
  const mockContainer = {
    clientWidth: 640,
    clientHeight: 480,
    addEventListener(type: string, fn: (ev: any) => void) {
      const list = containerListeners.get(type) ?? []
      list.push(fn)
      containerListeners.set(type, list)
    },
    removeEventListener(type: string, fn: (ev: any) => void) {
      const list = containerListeners.get(type) ?? []
      containerListeners.set(
        type,
        list.filter((item) => item !== fn),
      )
    },
    dispatch(type: string, ev: any) {
      for (const fn of containerListeners.get(type) ?? []) fn(ev)
    },
  } as unknown as HTMLElement & { dispatch: (t: string, ev: any) => void }

  const notices: Array<{ msg: string; level?: string }> = []
  const session = new TerminalSession(
    mockContainer,
    's1',
    {
      onState: () => {},
      onNotice: (msg, level) => notices.push({ msg, level }),
    },
    undefined,
    'remote-ssh',
  )
  await new Promise((r) => setTimeout(r, 0))

  try {
    const termAny = (session as any).term
    const keyHandler = termAny.customKeyHandler as (e: KeyboardEvent) => boolean

    // Ctrl+V remains raw terminal input (not intercepted as image paste)
    assert.equal(
      keyHandler({ type: 'keydown', key: 'v', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false } as KeyboardEvent),
      true,
    )

    // Plain-text paste is untouched by image handler
    let textPrevented = false
    mockContainer.dispatch('paste', {
      clipboardData: {
        getData: (t: string) => (t === 'text/plain' ? 'hello' : ''),
        items: [{ kind: 'file', type: 'image/png', getAsFile: () => new Blob(['x'], { type: 'image/png' }) }],
      },
      preventDefault: () => {
        textPrevented = true
      },
      stopPropagation: () => {},
    })
    assert.equal(textPrevented, false)
    assert.equal(uploadCalls, 0)

    // Image paste uploads and inserts path (bracketed when bracketedPasteMode=true)
    termAny.modes.bracketedPasteMode = true
    let imagePrevented = false
    mockContainer.dispatch('paste', {
      clipboardData: {
        getData: () => '',
        files: [new Blob(['pngdata'], { type: 'image/png' })],
      },
      preventDefault: () => {
        imagePrevented = true
      },
      stopPropagation: () => {},
    })
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(imagePrevented, true)
    assert.equal(uploadCalls, 1)
    assert.deepEqual(sentFrames, ['\x1b[200~/tmp/vtc-paste-abc123.png\x1b[201~'])

    // Drag-and-drop image file inserts plain path when bracketedPasteMode=false
    sentFrames.length = 0
    termAny.modes.bracketedPasteMode = false
    let dropPrevented = false
    mockContainer.dispatch('drop', {
      dataTransfer: {
        files: [new Blob(['pngdata'], { type: 'image/png' })],
      },
      preventDefault: () => {
        dropPrevented = true
      },
      stopPropagation: () => {},
    })
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(dropPrevented, true)
    assert.equal(uploadCalls, 2)
    assert.deepEqual(sentFrames, ['/tmp/vtc-paste-abc123.png'])

    // Staging failure surfaces localized notice and inserts nothing
    sentFrames.length = 0
    failUpload = true
    resetLocaleForTest('zh-CN')
    mockContainer.dispatch('paste', {
      clipboardData: {
        getData: () => '',
        files: [new Blob(['pngdata'], { type: 'image/png' })],
      },
      preventDefault: () => {},
      stopPropagation: () => {},
    })
    await new Promise((r) => setTimeout(r, 10))
    assert.deepEqual(sentFrames, [])
    assert.equal(notices.length, 1)
    assert.equal(notices[0].level, 'warning')
    assert.match(notices[0].msg, /图片粘贴失败/)
  } finally {
    session.dispose()
    assert.equal((containerListeners.get('paste') ?? []).length, 0)
    assert.equal((containerListeners.get('drop') ?? []).length, 0)
    globalThis.ResizeObserver = originalResizeObserver
    globalThis.WebSocket = originalWebSocket
    globalThis.location = originalLocation
    globalThis.fetch = originalFetch
    resetConfigForTest()
  }
})


