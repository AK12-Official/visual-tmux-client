export class Terminal {
  constructor(options) {
    this.options = options
    this.unicode = { activeVersion: '11' }
    this.cols = 80
    this.rows = 24
    this.textarea = null
    this.modes = { bracketedPasteMode: false }
    this._oscHandlers = new Map()
    this._dataListeners = []
    this.parser = {
      registerOscHandler: (ident, cb) => {
        this._oscHandlers.set(ident, cb)
        return { dispose: () => this._oscHandlers.delete(ident) }
      },
    }
    this._core = {
      _selectionService: {
        // Default mock matches xterm's mac-vs-other behavior until overridden.
        shouldForceSelection: (ev) => Boolean(ev.altKey && this.options?.macOptionClickForcesSelection),
      },
    }
  }

  loadAddon() {}
  open(container) {
    if (container && container.ownerDocument && typeof container.ownerDocument.createElement === 'function') {
      this.textarea = container.ownerDocument.createElement('textarea')
    }
  }
  onData(fn) {
    this._dataListeners.push(fn)
  }
  onBinary() {}
  attachCustomKeyEventHandler(fn) {
    this.customKeyHandler = fn
  }
  onResize() {}
  write() {}
  getSelection() {
    return null
  }
  selectAll() {
    this.selectAllCalled = true
  }
  focus() {}
  dispose() {}
}

export class FitAddon {
  constructor() {
    this.fitCount = 0
  }
  fit() {
    this.fitCount++
  }
  proposeDimensions() {
    return { cols: 80, rows: 24 }
  }
}

export class Unicode11Addon {}

export default {
  Terminal,
  FitAddon,
  Unicode11Addon,
}
