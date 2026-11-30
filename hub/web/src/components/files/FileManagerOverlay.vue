<script setup lang="ts">
defineOptions({ name: 'FileManagerOverlay' })
// The file manager. It owns every piece of its own state -- the loaded tree, the
// open tabs, the dirty set -- and discards all of it on close, so nothing here
// outlives the panel and no store or route is needed.
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'

import {
  FileApiError,
  createEntry,
  deleteEntry,
  fetchWorkingDirectory,
  probeFile,
  readFile,
  renameEntry,
  stampFromList,
  type Entry,
  type StartDirectory,
} from '../../files/api'
import { copyText, saveDownload } from '../../platform'
import { isDesktop } from '../../desktop'
import { basename, dirname, joinPath, quoteForShell } from '../../files/pathUtils'
import { createPending } from '../../files/pending'
import { reasonFor as reasonForCode } from '../../files/reasons'
import { createPathChanges } from '../../files/pathChanges'
import { getConfig } from '../../config'
import { getLocale, onLocaleChange, t, type SupportedLocale } from '../../i18n/index'
import type { Classification } from '../../files/classification'
import { choosePreview, editable, namesAnImage, presentation, wantsText } from '../../files/preview'
import { testHostCapabilities, type HostCapabilities, type HostItem } from '../../api'
import {
  anyDirty,
  beginSave,
  isDirty,
  panelElementId,
  reconcileTab,
  saveOpenFile,
  settleSave,
  tabElementId,
  type OpenFile,
} from '../../files/tabs'
import {
  cachedChildren,
  createTreeState,
  forgetDirectory,
  invalidateDirectory,
  isExpanded,
  loadDirectory,
  resetTreeState,
} from '../../files/tree'
import CodeEditor from './CodeEditor.vue'
import EditorTabs from './EditorTabs.vue'
import FileContextMenu from './FileContextMenu.vue'
import FileTree from './FileTree.vue'
import ImagePreview from './ImagePreview.vue'
import MarkdownPreview from './MarkdownPreview.vue'

// The session is a seed, not a dependency: it names the directory to open at,
// and it is where an inserted path goes. Saving reads and writes the hub's
// filesystem through the API, which does not need the session to exist -- so a
// null one means "no seed", not "close the manager". Killing the session the
// manager was opened from must not take unsaved edits with it.
const props = defineProps<{
  session: string | null
  hostId?: string
  hostName?: string
  hostRevision?: number
  hostCapabilities?: HostCapabilities
  availableHostIds?: string[]
  availableHosts?: HostItem[]
}>()
const host = computed(() => props.hostId ?? 'local')
const emit = defineEmits<{
  (e: 'close'): void
  (e: 'notice', text: string, level: 'error' | 'warning' | 'info'): void
  (e: 'insert-path', text: string, hostId?: string): void
  (e: 'dirty-change', dirty: boolean, dirtyHosts?: string[]): void
}>()

const initialConnRev = props.availableHosts?.find((h) => h.id === host.value)?.connectionRevision
const tree = reactive(createTreeState(host.value, initialConnRev))
// treeRef is the rendered tree, asked to put the keyboard back after an action
// removes or renames the row it was on.
const treeRef = ref<InstanceType<typeof FileTree> | null>(null)
// tabsRef is where the keyboard goes back after a tab is closed: its strip, and
// the tree when the strip has nothing left -- the panel is not rendered at all
// once no file is open, and the listing is what the user would act on next.
//
// listingRef is that column itself, which is what is left when there is no row to
// put the focus on: a directory still loading (the tree is not rendered while one
// is) or one with nothing in it.
const tabsRef = ref<InstanceType<typeof EditorTabs> | null>(null)
const listingRef = ref<HTMLElement | null>(null)
const current = ref('')
const loading = ref(true)
interface DirectoryErrorState {
  path: string
  code: string
}

// failure takes over the panel, so it is only ever set when there is nothing
// else to show. navError is reported alongside the listing and leaves it alone.
const failure = ref<DirectoryErrorState | null>(null)
const navError = ref<DirectoryErrorState | null>(null)
const currentLocale = ref<SupportedLocale>(getLocale())
let unlistenLocale: (() => void) | null = null

const displayFailure = computed(() => {
  void currentLocale.value
  if (!failure.value) return ''
  const reason = reasonFor(failure.value.code)
  return t('files.openFailed', { name: failure.value.path, reason })
})

const displayNavError = computed(() => {
  void currentLocale.value
  if (!navError.value) return ''
  const reason = reasonFor(navError.value.code)
  return t('files.openFailed', { name: navError.value.path, reason })
})
const tabs = ref<OpenFile[]>([])
const activePath = ref<string | null>(null)
const activeTabId = ref<number | null>(null)
const markdownView = reactive(new Map<string, 'source' | 'preview'>())
const menu = ref<{
  x: number
  y: number
  entry: Entry
  path: string
  /** opener is the row the menu was opened from, and where the focus goes back
   * to when it closes. Null when the event carried no element to return to. */
  opener: HTMLElement | null
} | null>(null)

// navigationAt is the ticket of the most recent goTo; an earlier one that
// finishes later must not write. openingKeys holds the host:path entries being read right now.
let navigationAt = 0
const openingKeys = new Set<string>()
function openingKey(hostId: string, path: string): string {
  return `${hostId}:${path}`
}
function hasOpeningForHost(hostId: string): boolean {
  const prefix = `${hostId}:`
  for (const k of openingKeys) {
    if (k.startsWith(prefix)) return true
  }
  return false
}
// saveTickets is the newest save attempted per tab session, so an out-of-order
// answer from an older one cannot be folded back in.
const saveTickets = new Map<number, number>()
// saving, renaming and deleting are the requests this manager has sent and not
// yet been answered about, by the path each one named. What each one is asked is
// different, which is why there are three: a rename outstanding when a save is
// answered means that answer describes a path the rename may have vacated, so it
// is not recorded (see settleSave), and a delete outstanding when a save is sent
// means the file is on its way out, so the save is not sent at all (see save).
//
// A count per path rather than a flag, because two of a kind can be in flight on
// one path at once. The two questions also look in *opposite* directions, which
// is what makes each of them the right one for its caller: isPending asks
// whether anything is outstanding for this path or for a directory above it, and
// idle waits for the writes naming this path or anything inside it. Both rules,
// with what they are for, are in files/pending.ts.
const saving = createPending()
const renaming = createPending()
const deleting = createPending()
// nextTabId numbers the editing sessions. See OpenFile.id for why an answer is
// matched to a session rather than to a path.
let nextTabId = 1

const editorRefs = new Map<number, { getContent: () => string; setContent?: (value: string, saved?: string) => void }>()
const initialEditorText = new Map<number, string>()

function setEditorRef(tabId: number, el: unknown): void {
  if (el && typeof (el as { getContent?: unknown }).getContent === 'function') {
    editorRefs.set(tabId, el as { getContent: () => string; setContent?: (value: string, saved?: string) => void })
  } else {
    const prev = editorRefs.get(tabId)
    const surviving = tabs.value.find((candidate) => candidate.id === tabId)
    if (prev && surviving) {
      // Preserve unsaved draft text if the editor temporarily unmounts while
      // its tab remains open (e.g., active tab cleared by discardHostDrafts).
      const content = prev.getContent()
      surviving.text = content
      initialEditorText.set(tabId, content)
    } else if (!surviving) {
      initialEditorText.delete(tabId)
    }
    editorRefs.delete(tabId)
  }
}

function attachLiveText(tab: OpenFile): OpenFile {
  let stored = tab.text
  if (!initialEditorText.has(tab.id) && editable(tab.name, tab.size, tab.binary)) {
    initialEditorText.set(tab.id, stored)
  }
  const wrapped: OpenFile = { ...tab }
  Object.defineProperty(wrapped, 'text', {
    enumerable: true,
    configurable: true,
    get() {
      const editor = editorRefs.get(wrapped.id)
      return editor ? editor.getContent() : stored
    },
    set(val: string) {
      stored = val
    },
  })
  return wrapped
}

function syncTabText(tab: OpenFile): OpenFile {
  const editor = editorRefs.get(tab.id)
  if (!editor) return tab
  tab.text = editor.getContent()
  return tab
}

function onTabDirtyChange(tabId: number, isD: boolean): void {
  const tab = tabs.value.find((candidate) => candidate.id === tabId)
  if (tab && tab.dirty !== isD) {
    tab.dirty = isD
  }
}

function toggleMarkdownView(tab: OpenFile): void {
  if (activeIsMarkdownSource.value) {
    syncTabText(tab)
    markdownView.set(tab.path, 'preview')
  } else {
    markdownView.set(tab.path, 'source')
  }
}

const active = computed(() => {
  if (activeTabId.value !== null) {
    const found = tabs.value.find((tab) => tab.id === activeTabId.value)
    if (found) return found
  }
  return tabs.value.find((tab) => tab.path === activePath.value) ?? null
})
const dirty = computed(() => anyDirty(tabs.value))
const preview = computed(() =>
  active.value === null ? null : presentation(active.value.name, active.value.size, active.value.binary),
)
const activeIsMarkdownSource = computed(
  () => active.value !== null && (markdownView.get(active.value.path) ?? 'source') === 'source',
)
// editorTabs is every open file whose contents the editor is holding -- which is
// every open file that is editable at all, not only the one on screen. All of
// them stay mounted: unmounting the editor for a file the user switched away
// from would take that file's undo history with it, and history is the thing a
// user reaches for precisely after switching away and back.
const editorTabs = computed(() =>
  tabs.value.filter((tab) => editable(tab.name, tab.size, tab.binary)),
)
// editorVisible says whether the active file is shown in the editor right now,
// as opposed to rendered Markdown or a preview of some other kind.
const editorVisible = computed(
  () =>
    preview.value === 'editor' || (preview.value === 'markdown' && activeIsMarkdownSource.value),
)
// notShown is why a file presented as information is not shown. The reasons are
// different facts and the panel says which one holds. A file whose bytes the hub
// read as binary, or an image too large to render, has a reason of its own that
// has nothing to do with reading. A tab that holds nothing *because* nobody read
// the file is the one a rename leaves behind: the name no longer says image, so
// there is no preview to fetch and no contents to edit, and the panel says that
// rather than describing the file as something nobody has looked at. An image
// name is the one case left out of it -- the size may be the reason, and the
// image preview is what knows it.
const notShown = computed(() => {
  const file = active.value
  if (file === null) return ''
  if (file.binary === null && !namesAnImage(file.name)) return t('files.notShownUnread')
  return t('files.notShownBinaryOrLarge')
})

const dirtyHosts = computed(() => {
  const set = new Set<string>()
  for (const tab of tabs.value) {
    if (isDirty(tab)) {
      set.add(tab.hostId ?? 'local')
    }
  }
  return Array.from(set)
})

watch(
  [dirty, dirtyHosts],
  ([isD, dHosts]) => emit('dirty-change', isD, dHosts),
  { immediate: true },
)

const capabilitiesByHost = reactive(new Map<string, HostCapabilities>())

function loadHostCapabilities(h: string) {
  if (props.hostCapabilities && (props.hostCapabilities.hostId === h || !props.hostCapabilities.hostId)) {
    capabilitiesByHost.set(h, props.hostCapabilities)
    return
  }
  if (!capabilitiesByHost.has(h)) {
    void testHostCapabilities(h)
      .then((caps) => capabilitiesByHost.set(h, caps))
      .catch(() => {})
  }
}

watch(
  () => props.hostCapabilities,
  (caps) => {
    if (caps) {
      const target = caps.hostId ?? props.hostId ?? 'local'
      capabilitiesByHost.set(target, caps)
    }
  },
  { immediate: true },
)

watch(
  () => props.hostId,
  (newHost) => {
    if (newHost) loadHostCapabilities(newHost)
  },
  { immediate: true },
)

const hostRevisions = reactive<Record<string, { revision?: number; connectionRevision?: number }>>({})

function currentHostConnRev(targetHost: string = host.value): number | undefined {
  return (
    hostRevisions[targetHost]?.connectionRevision ??
    props.availableHosts?.find((h) => h.id === targetHost)?.connectionRevision
  )
}

watch(
  () => props.availableHosts,
  (hosts) => {
    if (hosts) {
      for (const h of hosts) {
        hostRevisions[h.id] = {
          revision: h.revision,
          connectionRevision: h.connectionRevision,
        }
      }
      const curConnRev = currentHostConnRev(host.value)
      if (
        tree.connectionRevision !== undefined &&
        curConnRev !== undefined &&
        tree.connectionRevision !== curConnRev
      ) {
        // Connection configuration changed for this host.
        // Wipe cached tree state so entries from the previous connection are not
        // preserved or acted upon on the new connection.
        closeMenu()
        resetTreeState(tree, host.value, curConnRev)
        current.value = ''
        failure.value = null
        navError.value = null
        loading.value = true
        void startDirectory()
      } else if (curConnRev !== undefined) {
        tree.connectionRevision = curConnRev
      }
    }
  },
  { immediate: true, deep: true },
)

watch(
  [() => props.hostId, () => props.hostRevision],
  ([newHostId, newRev]) => {
    const h = (newHostId as string | undefined) ?? 'local'
    if (newRev !== undefined) {
      if (!hostRevisions[h]) hostRevisions[h] = {}
      hostRevisions[h].revision = newRev as number
    }
  },
  { immediate: true },
)

const activeHost = computed(() => active.value?.hostId ?? host.value)

const isTabHostRemoved = (tab: OpenFile): boolean => {
  const h = tab.hostId ?? 'local'
  if (h === 'local') return false
  if (!props.availableHostIds) return false
  return !props.availableHostIds.includes(h)
}

const hostRemoved = computed(() => {
  if (!active.value) return false
  return isTabHostRemoved(active.value)
})

const isTabRevisionStale = (tab: OpenFile): boolean => {
  const targetHost = tab.hostId ?? 'local'
  const currentInfo = hostRevisions[targetHost]
  if (targetHost === host.value) {
    if (tab.revision !== undefined && props.hostRevision !== undefined && tab.revision !== props.hostRevision) {
      return true
    }
  }
  if (currentInfo?.revision !== undefined && tab.revision !== undefined) {
    if (tab.revision !== currentInfo.revision) {
      return true
    }
  }
  if (currentInfo?.connectionRevision !== undefined && tab.connectionRevision !== undefined) {
    if (tab.connectionRevision !== currentInfo.connectionRevision) {
      return true
    }
  }
  return false
}

const revisionStale = computed(() => {
  const tab = active.value
  if (!tab) return false
  return isTabRevisionStale(tab)
})

const replacementUnsupported = computed(() => {
  const h = activeHost.value
  if (h && h !== 'local') {
    const caps = capabilitiesByHost.get(h)
    if (caps?.files && caps.files.atomicReplacement === false) {
      return true
    }
  }
  return false
})

const canSaveActive = computed(() => {
  if (!active.value) return false
  if (!isDirty(active.value)) return false
  if (hostRemoved.value) return false
  if (revisionStale.value) return false
  if (replacementUnsupported.value) return false
  return true
})

const saveButtonTitle = computed(() => {
  if (hostRemoved.value) {
    return t('files.hostRemovedTitle')
  }
  if (revisionStale.value) {
    return t('files.revisionConflictTitle')
  }
  if (replacementUnsupported.value) {
    return `${t('files.overwriteUnavailable')}: ${t('files.overwriteUnavailableTitle')}`
  }
  return t('files.save')
})

function discardHostDrafts(targetHostId: string) {
  const activeWasOnTarget = active.value !== null && (active.value.hostId ?? 'local') === targetHostId
  for (const t of tabs.value) {
    if ((t.hostId ?? 'local') === targetHostId) {
      initialEditorText.delete(t.id)
    } else {
      syncTabText(t)
    }
  }
  tabs.value = tabs.value.filter((t) => (t.hostId ?? 'local') !== targetHostId)
  if (activeWasOnTarget) {
    const fallback = tabs.value[tabs.value.length - 1] ?? null
    activePath.value = fallback?.path ?? null
    activeTabId.value = fallback?.id ?? null
  }
}


/** REASONS and reasonFor live in files/reasons.ts, where a test can hold them
 * against the codes the hub's file routes actually answer with. A code with no
 * entry does not fail anything -- it shows the user the identifier itself -- so
 * the two sides have to be checked against each other somewhere. */
function reasonFor(code: string): string {
  return reasonForCode(code, fileSizeLimit(), formatSize)
}

/** fileSizeLimit reads the hub's per-file limit, or zero when it did not say. */
function fileSizeLimit(): number {
  try {
    return getConfig().files.max_file_size
  } catch {
    // A refusal must still be reportable before the configuration has loaded.
    return 0
  }
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MiB`
}

function report(err: unknown, actionKey: string, params: Record<string, unknown> = {}) {
  const code = err instanceof FileApiError ? err.code : String(err)
  const reason = reasonFor(code)
  emit('notice', t(actionKey, { ...params, reason }), 'error')
}

/** reportRemoved says that a file the hub had already been asked for was deleted
 * before the answer landed.
 *
 * A read this manager has sent is granted before the answer arrives, so a delete
 * answered in between does not stop it: the contents come back for a path that
 * is gone. The delete sweeps the tabs it finds afterwards, and this is the other
 * half of that sweep -- the answer that lands after it would install a tab
 * naming nothing, whose save is answered not_found with no way out through the
 * interface. What records that is the delete itself, for the reads that were
 * travelling when it was answered; see files/pathChanges.ts.
 *
 * A directory being deleted takes its open files with it, which resolves the
 * same way, so there is one thing to say about both. Naming the file rather than
 * the path because the name is what the user clicked. */
function reportRemoved(name: string) {
  emit('notice', t('files.fileDeletedBeforeOpen', { name }), 'warning')
}

/** openWithoutReading opens a tab for a file whose contents are not read: an
 * image, which the preview fetches for itself, or something the hub read as
 * binary. The size is whichever of the two observations is truthful.
 *
 * The path is corrected for a rename that landed while this was travelling, the
 * same way the read path corrects its own. Asking the hub is an await, and a
 * rename completing inside it moves the file exactly as a read's await allows --
 * so a tab built at the old name would name a file that is gone, and a click on
 * the new name would open a second tab for the one file. */
function openWithoutReading(
  path: string,
  startedAt: number,
  entry: Entry,
  size: number,
  binary: Classification,
  targetHostId: string = host.value,
  targetRevision: number | undefined = props.hostRevision,
  targetConnectionRev: number | undefined = hostRevisions[targetHostId]?.connectionRevision ??
    props.availableHosts?.find((h) => h.id === targetHostId)?.connectionRevision,
) {
  const at = getChanges(targetHostId, targetConnectionRev).resolve(path, startedAt)
  if (at === null) {
    reportRemoved(entry.name)
    return
  }
  const existing = tabs.value.find((tab) => tab.path === at && (tab.hostId ?? 'local') === targetHostId)
  if (existing) {
    if (host.value === targetHostId) {
      activePath.value = existing.path
      activeTabId.value = existing.id
    }
    return
  }
  const newTab: OpenFile = {
    id: nextTabId++,
    hostId: targetHostId,
    revision: targetRevision,
    connectionRevision: targetConnectionRev,
    path: at,
    name: basename(at),
    text: '',
    saved: '',
    // From the listing, which reports milliseconds only. These files are
    // never saved, so the weaker precision costs nothing.
    stamp: stampFromList(entry.mtime),
    size,
    binary,
  }
  tabs.value = [...tabs.value, attachLiveText(newTab)]
  if (host.value === targetHostId) {
    activePath.value = at
    activeTabId.value = newTab.id
  }
}

/** onImageTooLarge records the size an image preview refused to render.
 *
 * The tab's size came from a directory listing, and that is the only thing that
 * ever said this file was small enough to render. Correcting it is the whole
 * fix: how a file is presented is decided from its name and its size, so once
 * the size is true the file presents as information with a download action --
 * which is what the specification asks for above the bound. */
function onImageTooLarge(path: string, size: number) {
  tabs.value = tabs.value.map((tab) => (tab.path === path ? attachLiveText({ ...tab, size }) : tab))
  emit('notice', t('files.fileTooLargeForView', { name: basename(path), size: formatSize(size) }), 'warning')
}

/** goTo loads a directory and makes it the current one.
 *
 * A refused navigation must not throw away what the user is looking at: stepping
 * up out of a configured boundary is an ordinary thing to try, and it should
 * answer with a reason while leaving the listing in place. Only a failure with
 * nothing on screen yet takes over the panel, because then the reason is all
 * there is to show. */
async function goTo(path: string) {
  // Each navigation takes a ticket, and only the newest one may write. The header
  // buttons stay live while a load is in flight, so two navigations can overlap:
  // without this, the slower one lands last and moves the manager to a directory
  // the user has already left -- or reports an error about one.
  const attempt = ++navigationAt
  const targetHost = host.value
  const targetConnRev = currentHostConnRev(targetHost)
  loading.value = true
  navError.value = null
  try {
    await loadDirectory(tree, path, true, targetHost, targetConnRev)
    if (attempt !== navigationAt || host.value !== targetHost || currentHostConnRev(targetHost) !== targetConnRev) return
    current.value = path
    failure.value = null
  } catch (err) {
    if (attempt !== navigationAt || host.value !== targetHost || currentHostConnRev(targetHost) !== targetConnRev) return
    const detail = err instanceof FileApiError ? err.code : String(err)
    if (current.value === '') {
      failure.value = { path, code: detail }
    } else {
      navError.value = { path, code: detail }
    }
  } finally {
    if (attempt === navigationAt && host.value === targetHost && currentHostConnRev(targetHost) === targetConnRev) {
      loading.value = false
    }
  }
}

/**
 * startDirectory picks where the manager opens.
 *
 * The pane's working directory is read once, as a seed. If the hub reports that
 * it substituted one -- the pane is outside a configured boundary, and only the
 * hub can know that -- the manager opens there and says so. Otherwise the seed
 * may still be unusable for a reason that is not the boundary, such as a shell
 * whose directory was removed, so its nearest listable ancestor is used instead:
 * an ancestor that still exists beats an error.
 */
async function startDirectory(): Promise<void> {
  const targetHost = host.value
  const targetConnRev = currentHostConnRev(targetHost)
  let seed: StartDirectory = { path: '', substituted: false }
  if (props.session === null) {
    if (host.value !== targetHost || currentHostConnRev(targetHost) !== targetConnRev) return
    await goTo('/')
    return
  }
  try {
    seed = await fetchWorkingDirectory(props.session, targetHost)
  } catch {
    seed = { path: '', substituted: false }
  }
  if (host.value !== targetHost || currentHostConnRev(targetHost) !== targetConnRev) return
  if (seed.path === '') {
    await goTo('/')
    return
  }

  if (seed.substituted) {
    await goTo(seed.path)
    if (host.value !== targetHost || currentHostConnRev(targetHost) !== targetConnRev) return
    emit('notice', t('files.openedOutsideBoundary', { path: seed.path }), 'warning')
    return
  }

  let probe = seed.path
  for (;;) {
    try {
      await loadDirectory(tree, probe, false, targetHost, targetConnRev)
      if (host.value !== targetHost || currentHostConnRev(targetHost) !== targetConnRev) return
      current.value = probe
      loading.value = false
      if (probe !== seed.path) {
        emit('notice', t('files.openedDirNotAccessible', { path: probe, sessionPath: seed.path }), 'warning')
      }
      return
    } catch (err) {
      if (host.value !== targetHost || currentHostConnRev(targetHost) !== targetConnRev) return
      const code = err instanceof FileApiError ? err.code : ''
      // A directory that is merely not permitted may still have an ancestor that
      // is, and under an unrestricted boundary there is no configured root to be
      // moved to -- so walking up is what turns a refusal into somewhere to stand.
      if (code !== 'not_found' && code !== 'path_not_allowed') {
        report(err, 'files.openFailed', { name: probe })
        failure.value = { path: probe, code: code || 'error' }
        loading.value = false
        return
      }
      const parent = dirname(probe)
      if (parent === probe) break
      probe = parent
    }
  }

  // Nothing on the way up could be listed, so stay where the session is and show
  // why: a blank panel would hide the boundary that caused it.
  if (host.value !== targetHost || currentHostConnRev(targetHost) !== targetConnRev) return
  current.value = seed.path
  await goTo(seed.path)
}

/**
 * openFile opens a file in a tab.
 *
 * A file that will be presented as an image or as information is never read as
 * text: its bytes are fetched by the preview that needs them, or not at all. Only
 * something that ends up in the editor is decoded here.
 */
async function openFile(entry: Entry, path: string) {
  if (loading.value || current.value === '') {
    emit('notice', t('files.openDirReloading', { name: entry.name }), 'warning')
    return
  }
  const parentDir = dirname(path)
  const dirEntries = cachedChildren(tree, parentDir)
  if (dirEntries && !dirEntries.some((e) => e.name === entry.name)) {
    emit('notice', t('files.openEntryMissing', { name: entry.name }), 'error')
    return
  }
  const targetHostId = host.value
  const targetRevision = props.hostRevision
  const targetConnectionRev = tree.connectionRevision ?? currentHostConnRev(targetHostId)
  const currentConnRev = currentHostConnRev(targetHostId)
  if (
    tree.connectionRevision !== undefined &&
    currentConnRev !== undefined &&
    tree.connectionRevision !== currentConnRev
  ) {
    emit('notice', t('files.openHostConfigChanged', { name: entry.name }), 'error')
    return
  }
  const opKey = openingKey(targetHostId, path)

  // The path as asked for, not as some earlier rename moved it: nothing has
  // happened *during* this read yet, so there is nothing to correct for.
  const existing = tabs.value.find((tab) => tab.path === path && (tab.hostId ?? 'local') === targetHostId)
  if (existing) {
    if (host.value === targetHostId) {
      activePath.value = existing.path
      activeTabId.value = existing.id
    }
    return
  }
  // A second click while the first read is still in flight would otherwise open
  // the same file twice, and two tabs carrying one key are two tabs that
  // disagree about what they are showing.
  if (openingKeys.has(opKey)) return
  openingKeys.add(opKey)
  const hostChanges = getChanges(targetHostId, targetConnectionRev)
  const startedAt = hostChanges.generation()

  try {
    const kind = choosePreview(entry.name, entry.size)
    if (kind === 'image') {
      // Never read and never asked about: how it is shown is decided from its
      // name, which is all anyone knows.
      openWithoutReading(path, startedAt, entry, entry.size, null, targetHostId, targetRevision, targetConnectionRev)
      return
    }

    // A name that calls a file binary, or an image too large to render, is a
    // guess about contents the hub is the one that can read. One bodyless
    // request gets its answer, and that answer decides: text the name called
    // binary opens in the editor rather than being refused a look. The size is
    // corrected at the same time, since a listing read earlier is the only thing
    // that ever said how big this file is.
    let size = entry.size
    if (kind === 'info') {
      const probed = await probeFile(path, targetHostId)
      // The listing's size stands in when the hub did not report one: it is only
      // ever displayed for a file that is not read as text.
      size = probed.size ?? entry.size
      if (probed.binary) {
        openWithoutReading(path, startedAt, entry, size, true, targetHostId, targetRevision, targetConnectionRev)
        return
      }
    }

    const contents = await readFile(path, targetHostId)
    const currentConnRevAfter = currentHostConnRev(targetHostId)
    if (
      targetConnectionRev !== undefined &&
      currentConnRevAfter !== undefined &&
      targetConnectionRev !== currentConnRevAfter
    ) {
      emit('notice', t('files.openHostChangedWhileLoading', { name: entry.name }), 'warning')
      return
    }
    // A rename while this read was travelling moved the file. The tab belongs
    // where the file is now: built at the old name it would look openable and
    // then refuse to save, which is the stranding retargetTabs exists to avoid.
    //
    // Only a rename that happened *during* this read counts, which is what the
    // generation it started in is for. A read that started after a rename is about
    // whatever is at that name now -- possibly a file the user has just created
    // there -- and following an older record would open a different file under
    // the wrong name and then save over it.
    const at = hostChanges.resolve(path, startedAt)
    // A delete of this path, or of a directory holding it, was answered while
    // this read was travelling: the answer describes a file that is gone, and
    // installing it would leave a tab naming nothing.
    if (at === null) {
      reportRemoved(entry.name)
      return
    }
    // Two paths can resolve to one name after a rename, and a click on the new
    // name during the flight arrives with a different one -- so the check at the
    // top has to happen again here, or two tabs end up sharing a path.
    const duplicate = tabs.value.find((tab) => tab.path === at && (tab.hostId ?? 'local') === targetHostId)
    if (duplicate) {
      if (host.value === targetHostId) {
        activePath.value = at
        activeTabId.value = duplicate.id
      }
      return
    }

    const newTab: OpenFile = {
      id: nextTabId++,
      hostId: targetHostId,
      revision: targetRevision,
      connectionRevision: targetConnectionRev,
      path: at,
      name: basename(at),
      text: contents.text,
      saved: contents.text,
      stamp: contents.stamp,
      size,
      binary: contents.binary,
    }
    tabs.value = [...tabs.value, attachLiveText(newTab)]
    if (host.value === targetHostId) {
      activePath.value = at
      activeTabId.value = newTab.id
    }
  } catch (err) {
    report(err, 'files.openFailed', { name: entry.name })
  } finally {
    openingKeys.delete(opKey)
    // The record only exists for reads that are travelling; with none left it
    // would start redirecting files created at those names later on.
    if (!hasOpeningForHost(targetHostId)) hostChanges.clear()
  }
}

async function toggleDirectory(path: string) {
  if (isExpanded(tree, path)) {
    tree.expanded.delete(path)
    return
  }
  const targetHost = host.value
  const targetConnRev = currentHostConnRev(targetHost)
  try {
    await loadDirectory(tree, path, false, targetHost, targetConnRev)
    if (host.value !== targetHost || currentHostConnRev(targetHost) !== targetConnRev) return
    tree.expanded.add(path)
  } catch (err) {
    if (host.value !== targetHost || currentHostConnRev(targetHost) !== targetConnRev) return
    report(err, 'files.expandFailed', { name: basename(path) })
  }
}

/** save writes one tab, named by its session rather than by its path.
 *
 * The session, the path, and the text are captured together as one SaveRequest
 * before the write travels, and the answer is matched against that same object.
 * Everything here happens around an await: the user can rename the file or
 * switch tabs while the write is in flight, and a rename is the one that bites.
 * It moves the tab to a new path and replaces the tab object, so anything read
 * again at answer time would describe the tab as it now is -- and agreeing with
 * itself is what would mark the file at the new path saved by a write that named
 * the old one. See settleSave. */
async function save(
  force = false,
  tabId: number | null = active.value?.id ?? null,
  allowOtherNames = false,
) {
  const tab = tabs.value.find((candidate) => candidate.id === tabId)
  if (!tab) return
  const tabHost = tab.hostId ?? 'local'

  if (isTabHostRemoved(tab)) {
    emit(
      'notice',
      'Cannot save: host has been removed. Drafts remain available for local copying.',
      'error',
    )
    return
  }
  if (isTabRevisionStale(tab)) {
    emit(
      'notice',
      'Cannot save: host configuration has changed (revision conflict). Reconcile before saving.',
      'error',
    )
    return
  }

  if (tabHost !== 'local') {
    const caps = capabilitiesByHost.get(tabHost)
    if (caps?.files && caps.files.atomicReplacement === false) {
      emit(
        'notice',
        'Overwrite is unavailable on this host: remote server does not support atomic replacement.',
        'error',
      )
      return
    }
  }

  // A file on its way out is not one to write to. The delete below waits for the
  // saves it found travelling, and this is the other direction: a save started
  // while a delete is in flight would reach the hub in an order neither request
  // can see, and could put the file back after the user was told it was gone.
  //
  // The query runs *upwards* -- it is true when this path, or a directory above
  // it, has a delete in flight -- so a file inside a directory being deleted is
  // refused as well as the entry itself.
  if (deleting.isPending(tab.path, tabHost)) {
    // What is known, and no more: a delete of this file, or of a directory above
    // it, has been sent. Whether it will succeed is not known here, and saying
    // the file "is being deleted" and then failing to delete it would be the
    // refusal explaining itself with something that did not happen.
    emit(
      'notice',
      `A delete of ${tab.name} or of a directory above it is in flight, so it was not saved.`,
      'warning',
    )
    return
  }

  // Only the newest save for a session may fold its result back in. Two saves in
  // flight (edit again while the first is travelling) can resolve out of order,
  // and the older answer would mark the tab clean at a text and a time that are
  // not what is on disk.
  const ticket = (saveTickets.get(tab.id) ?? 0) + 1
  saveTickets.set(tab.id, ticket)

  syncTabText(tab)
  const request = beginSave(tab, force, allowOtherNames)
  saving.begin(request.path, tabHost)
  try {
    const stamp = await saveOpenFile(request, tabHost)
    if (!isSameTab(tab.id)) return
    if (saveTickets.get(tab.id) !== ticket) return
    const currentTabAfterSave = liveTab(tab.id)
    if (currentTabAfterSave && currentTabAfterSave.connectionRevision !== tab.connectionRevision) {
      return
    }
    if (currentTabAfterSave) {
      syncTabText(currentTabAfterSave)
    }
    const settled = settleSave(tabs.value, request, stamp, renaming.isPending(request.path, tabHost))
    tabs.value = settled.files.map((f) => (f.id === tab.id ? attachLiveText(f) : f))
    if (settled.outcome === 'raced') {
      emit(
        'notice',
        // Naming the directory as well as the file, because a rename of either is
        // what this branch covers: the check is by path and a path has ancestors.
        `A rename of ${tab.name} or of a directory above it was in flight while it was saved, ` +
          `so the answer was not recorded. Save again once the rename finishes.`,
        'warning',
      )
    }
    if (settled.outcome === 'moved') {
      const moved = liveTab(tab.id)
      emit(
        'notice',
        `${tab.name} moved to ${moved?.path ?? 'another path'} while it was being saved, so the ` +
          `answer was not recorded against it. Save again to write the edit to the new name.`,
        'warning',
      )
    }
  } catch (err) {
    if (!isSameTab(tab.id)) return
    if (saveTickets.get(tab.id) !== ticket) return
    const currentTabAfterErr = liveTab(tab.id)
    if (currentTabAfterErr && currentTabAfterErr.connectionRevision !== tab.connectionRevision) {
      return
    }
    const moved = liveTab(tab.id)
    if (moved && moved.path !== request.path) {
      // The path moved, so the question a conflict prompt would ask -- overwrite
      // the file that changed? -- would be about a file this tab no longer
      // holds. Answering it would write to whatever is at the new name instead,
      // which the user was never asked about.
      report(err, 'files.saveMovedFailed', { name: tab.name, movedPath: moved.path })
      return
    }
    if (err instanceof FileApiError && err.code === 'outcome_unknown') {
      emit('notice', t('files.saveOutcomeUncertain', { name: tab.name }), 'warning')
      return
    }
    if (
      err instanceof FileApiError &&
      (err.code === 'host_unsupported' || err.code === 'unsupported_operation')
    ) {
      emit('notice', t('files.saveFailedAtomicUnsupported', { name: tab.name }), 'error')
      return
    }
    if (err instanceof FileApiError && err.code === 'host_revision_conflict') {
      emit('notice', t('files.saveFailedHostRevisionConflict', { name: tab.name }), 'error')
      return
    }
    if (err instanceof FileApiError && err.code === 'host_not_found') {
      emit('notice', t('files.saveFailedHostNotFound', { name: tab.name }), 'error')
      return
    }
    if (err instanceof FileApiError && err.code === 'conflict') {
      const overwrite = window.confirm(
        t('files.changedOnDiskPrompt', { name: tab.name }),
      )
      // The agreement about other names travels with the retry: the user gave it
      // for this write, and asking for it again on the way to the same write
      // would be the manager forgetting an answer it already has.
      if (overwrite) await save(true, tab.id, allowOtherNames)
      return
    }
    if (err instanceof FileApiError && err.code === 'other_names') {
      // The hub will not replace a file that is reachable under other names
      // without being told that the user knows what that means: the replacement
      // is a new file, so every other name keeps the contents it had, and the
      // user is the only one who can decide to have it that way.
      const isRemote = (tab.hostId ?? host.value) !== 'local'
      const replace = window.confirm(
        isRemote
          ? t('files.otherNamesRemotePrompt', { name: tab.name })
          : t('files.otherNamesLocalPrompt', { name: tab.name }),
      )
      if (replace) await save(force, tab.id, true)
      return
    }
    report(err, 'files.saveFailed', { name: tab.name })
  } finally {
    // The path the write named, not the tab's: a rename during the flight moved
    // the tab, and it is the write that was outstanding.
    saving.end(request.path, tabHost)
  }
}

/** reconcile re-reads an open file from disk, reconciling state without silently
 * discarding local edits. */
async function reconcile(id: number) {
  const tab = liveTab(id)
  if (!tab) return
  const tabHost = tab.hostId ?? 'local'
  const startRev =
    hostRevisions[tabHost]?.revision ??
    props.availableHosts?.find((h) => h.id === tabHost)?.revision ??
    (tabHost === host.value ? props.hostRevision : undefined)
  const startConnRev =
    hostRevisions[tabHost]?.connectionRevision ??
    props.availableHosts?.find((h) => h.id === tabHost)?.connectionRevision
  try {
    const contents = await readFile(tab.path, tabHost)
    const currentTab = liveTab(id)
    if (!currentTab) return

    const currentRev =
      hostRevisions[tabHost]?.revision ??
      props.availableHosts?.find((h) => h.id === tabHost)?.revision ??
      (tabHost === host.value ? props.hostRevision : undefined)
    const currentConnRev =
      hostRevisions[tabHost]?.connectionRevision ??
      props.availableHosts?.find((h) => h.id === tabHost)?.connectionRevision

    if (
      (startConnRev !== undefined && currentConnRev !== undefined && startConnRev !== currentConnRev) ||
      (startRev !== undefined && currentRev !== undefined && startRev !== currentRev)
    ) {
      emit(
        'notice',
        t('files.reconcileFailedHostRevisionConflict', { name: tab.name }),
        'warning',
      )
      return
    }

    syncTabText(currentTab)
    let discardEdits = false
    if (isDirty(currentTab) && contents.text !== currentTab.text) {
      discardEdits = window.confirm(
        t('files.reconcileDiscardPrompt', { name: currentTab.name }),
      )
    }

    const result = reconcileTab(currentTab, contents, discardEdits)
    tabs.value = tabs.value.map((t) =>
      t.id === id
        ? attachLiveText({
            ...result.file,
            revision: currentRev,
            connectionRevision: currentConnRev,
          })
        : t,
    )
    if (result.outcome === 'reloaded') {
      initialEditorText.set(id, result.file.text)
      editorRefs.get(id)?.setContent?.(result.file.text, result.file.saved)
    }

    if (result.outcome === 'matched') {
      emit('notice', t('files.reconcileClean', { name: currentTab.name }), 'info')
    } else if (result.outcome === 'preserved') {
      emit('notice', t('files.reconcilePreservedEdits', { name: currentTab.name }), 'warning')
    } else {
      emit('notice', t('files.reconcileReloaded', { name: currentTab.name }), 'info')
    }
  } catch (err) {
    report(err, 'files.reconcileFailed', { name: tab.name })
  }
}

// changesByHost records what happened to a path -- a rename that moved it, a delete
// that removed it -- for the reads that were travelling when it happened on that host.
const changesByHost = new Map<string, ReturnType<typeof createPathChanges>>()
function changesKey(targetHost: string, targetConnRev?: number): string {
  return `${targetHost}:${targetConnRev ?? 0}`
}

function getChanges(targetHost: string, targetConnRev?: number) {
  const key = changesKey(targetHost, targetConnRev)
  let c = changesByHost.get(key)
  if (!c) {
    c = createPathChanges()
    changesByHost.set(key, c)
  }
  return c
}

/** liveTab is the tab as it is now, by session.
 *
 * Everything that happens during a round trip replaces the tab object -- a
 * rename retargets it, a save rewrites it -- so a reference captured before an
 * await is a snapshot, and anything that has to be current must be looked up
 * again rather than held. */
function liveTab(id: number): OpenFile | undefined {
  return tabs.value.find((candidate) => candidate.id === id)
}

/** tabMatchesScope reports whether a tab belongs to the specified host and connection revision. */
function tabMatchesScope(tab: OpenFile, targetHost: string, targetConnRev?: number): boolean {
  if ((tab.hostId ?? 'local') !== targetHost) return false
  if (targetConnRev !== undefined) {
    return tab.connectionRevision === targetConnRev
  }
  return tab.connectionRevision === undefined
}

/** isSameTab reports whether the editing session a save started from is still
 * open.
 *
 * Closing a file and reopening it gives a new session holding whatever was read
 * the second time; an answer meant for the first would be folded into the second,
 * marking it saved at a text and a time that describe a write it never made. A
 * rename keeps the session, because the tab that is now at the new path is the
 * one that asked -- which is why the path is checked separately, in settleSave. */
function isSameTab(id: number): boolean {
  return liveTab(id) !== undefined
}

function closeTab(path: string, id?: number) {
  const tab = tabs.value.find((candidate) => id !== undefined ? candidate.id === id : candidate.path === path)
  if (tab && isDirty(tab) && !window.confirm(t('files.closeTabUnsavedPrompt', { name: tab.name }))) {
    return
  }
  tabs.value = tabs.value.filter((candidate) => id !== undefined ? candidate.id !== id : candidate.path !== path)
  if (activeTabId.value === tab?.id || (!activeTabId.value && activePath.value === path)) {
    const nextTab = tabs.value.length > 0 ? tabs.value[tabs.value.length - 1] : null
    activeTabId.value = nextTab ? nextTab.id : null
    activePath.value = nextTab ? nextTab.path : null
  }
  void replaceTabFocus()
}

/** replaceTabFocus puts the keyboard back after a tab closes.
 *
 * The element that had the focus -- the tab itself, or the close button beside it
 * -- is removed with the tab, and the browser leaves the focus on the document
 * body: the next Tab then starts from the top of the page, and the file the user
 * was working on is no longer reachable from where they are. The strip takes it
 * back on whichever tab is active now, or on the listing when the last tab has
 * gone and there is nothing left in the strip.
 *
 * Left alone when the focus is somewhere else, which is the user having moved it
 * -- the same rule the tree's restore follows. */
async function replaceTabFocus() {
  await nextTick()
  if (!focusIsNowhere()) return
  // The listing column rather than a row of it when there is no row: a directory
  // being loaded renders no tree at all, and an empty one renders no row, so
  // there would otherwise be nowhere to put the keyboard and it would stay on the
  // body.
  if (tabsRef.value?.focusActiveTab()) return
  if (!treeRef.value?.focusFirstRow()) listingRef.value?.focus()
}

/** requestClose warns before discarding unsaved edits, which are not recoverable
 * once the panel is gone. */
function requestClose() {
  if (dirty.value && !window.confirm(t('files.closeManagerUnsavedPrompt'))) {
    return
  }
  emit('close')
}

/** refreshCurrent re-reads what is on screen.
 *
 * That is the current directory and every directory the user has opened beneath
 * it, because those are the listings being displayed and a stale one shows rows
 * for entries that are gone. Anything merely cached is left alone: it is not
 * being displayed, and the next visit reads it. */
async function refreshCurrent() {
  if (current.value === '') return
  await goTo(current.value)
  await resyncExpanded(current.value)
}

/** resyncExpanded re-reads every directory the user has opened beneath `root`.
 *
 * A directory that changed outside the manager has to show what it holds now; a
 * directory that was deleted has to stop rendering its old contents, and
 * forgetting it is what makes it render closed. */
async function resyncExpanded(root: string) {
  const prefix = root === '/' ? '/' : `${root}/`
  const open = [...tree.expanded].filter((path) => path.startsWith(prefix))
  const targetHost = host.value
  const targetConnRev = currentHostConnRev(targetHost)
  let reported = false
  const note = (err: unknown, path: string) => {
    if (host.value !== targetHost || currentHostConnRev(targetHost) !== targetConnRev) return
    // Reported once: the usual cause takes out a whole subtree at a time, and a
    // notice per directory would bury the one that says what happened.
    if (reported) return
    report(err, 'files.reloadFailed', { name: basename(path) })
    reported = true
  }

  for (const path of open) {
    if (host.value !== targetHost || currentHostConnRev(targetHost) !== targetConnRev) return
    try {
      await loadDirectory(tree, path, true, targetHost, targetConnRev)
    } catch (err) {
      if (host.value !== targetHost || currentHostConnRev(targetHost) !== targetConnRev) return
      // A transport failure says nothing about the directory -- it may be there
      // and simply unreachable -- so what is cached stays, and a later refresh
      // can settle it. Only an answer from the hub justifies forgetting it, and
      // forgetting is what stops it rendering contents it no longer has.
      if (!(err instanceof FileApiError)) {
        note(err, path)
        continue
      }
      forgetDirectory(tree, path)
      note(err, path)
    }
  }
}

/** settleMutation brings the tree back in step after something on disk changed.
 *
 * The entry that changed is forgotten outright -- if it was a directory, what is
 * cached beneath it describes something that no longer exists, and the same
 * applies to whatever now stands at `destination`. The directory it was in is
 * only invalidated, and then re-read if the user is looking at it, so the result
 * appears where they made the change instead of blanking the tree. */
async function settleMutation(
  changed: string,
  destination = '',
  targetHost = host.value,
  targetConnRev = currentHostConnRev(targetHost),
) {
  if (host.value !== targetHost || currentHostConnRev(targetHost) !== targetConnRev) return
  // Standing inside what was just removed: move to where it was, rather than
  // leaving the tree rooted at a directory that is gone.
  if (current.value === changed || current.value.startsWith(`${changed}/`)) {
    current.value = dirname(changed)
  }

  const parent = dirname(changed)
  const parentWasOpen = isExpanded(tree, parent)
  forgetDirectory(tree, changed)
  if (destination !== '') forgetDirectory(tree, destination)
  invalidateDirectory(tree, parent)
  if (parent !== current.value && parentWasOpen) {
    try {
      await loadDirectory(tree, parent, true, targetHost, targetConnRev)
      if (host.value !== targetHost || currentHostConnRev(targetHost) !== targetConnRev) return
      tree.expanded.add(parent)
    } catch (err) {
      if (host.value !== targetHost || currentHostConnRev(targetHost) !== targetConnRev) return
      report(err, 'files.reloadFailed', { name: basename(parent) })
    }
  }
  if (host.value !== targetHost || currentHostConnRev(targetHost) !== targetConnRev) return
  await goTo(current.value)
}

async function createHere(isDir: boolean) {
  // Nothing is being shown yet, so there is no directory to create in. The
  // buttons are disabled in that state; this is the same rule at the point that
  // matters, because joinPath('', name) would name a path at the filesystem root.
  if (current.value === '' || loading.value) {
    emit('notice', t('files.createDirReloading'), 'warning')
    return
  }
  const targetHost = host.value
  const targetConnectionRev = tree.connectionRevision ?? currentHostConnRev(targetHost)
  const currentConnRev = currentHostConnRev(targetHost)
  if (
    tree.connectionRevision !== undefined &&
    currentConnRev !== undefined &&
    tree.connectionRevision !== currentConnRev
  ) {
    emit('notice', t('files.createHostConfigChanged'), 'error')
    return
  }
  // A create is deliberately not ordered against an outstanding delete, unlike a
  // save: one that lands before the unlink has its empty file removed, and one
  // that lands after leaves exactly what the user asked for. Nothing of theirs is
  // lost either way -- though which of the two the screen is left showing is not
  // guaranteed, since the two listings race -- so there is nothing here for the
  // ordering to protect.
  const name = window.prompt(isDir ? t('files.newDirectoryPrompt') : t('files.newFilePrompt'))
  if (!name) return
  const nowConnRev = currentHostConnRev(targetHost)
  if (
    targetConnectionRev !== undefined &&
    nowConnRev !== undefined &&
    targetConnectionRev !== nowConnRev
  ) {
    emit('notice', t('files.createHostChangedDuringPrompt'), 'warning')
    return
  }
  const path = joinPath(current.value, name)
  try {
    await createEntry(path, isDir, targetHost, targetConnectionRev)
    const nowRev = currentHostConnRev(targetHost)
    if (
      targetConnectionRev !== undefined &&
      nowRev !== undefined &&
      nowRev !== targetConnectionRev
    ) {
      emit('notice', t('files.createdOnPreviousConnection', { name }), 'info')
    } else if (host.value === targetHost && nowRev === targetConnectionRev) {
      await settleMutation(path, '', targetHost, targetConnectionRev)
      if (!isDir) await openFile({ name, is_dir: false, size: 0, mtime: 0 }, path)
    }
  } catch (err) {
    if (err instanceof FileApiError && err.code === 'host_revision_conflict') {
      emit('notice', t('files.createFailedHostConfigChanged', { name }), 'error')
      return
    }
    report(err, 'files.createFailedNamed', { name })
  }
}

/** retargetTabs moves the tabs that named an entry, or anything under it, to
 * where it is now.
 *
 * A tab left on the old path would save to a file that no longer exists, which
 * strands the edit: the hub answers not_found and there is no way out through
 * the UI. Renaming a directory carries its open files with it. */
function retargetTabs(
  path: string,
  target: string,
  name: string,
  targetHost: string = host.value,
  targetConnectionRev: number | undefined = currentHostConnRev(targetHost),
) {
  const prefix = `${path}/`
  getChanges(targetHost, targetConnectionRev).record(path, target)

  // Where each tab that followed the rename ends up. A name freed outside the
  // manager -- a file removed from the terminal -- can already have a tab on it,
  // and the rename then lands on that name: the tab that follows the file is the
  // one to keep, because the other names something that is gone, and two tabs for
  // one path make the editor show whichever was opened first.
  const moving = new Map<number, string>()
  for (const tab of tabs.value) {
    if (!tabMatchesScope(tab, targetHost, targetConnectionRev)) continue
    if (tab.path === path) moving.set(tab.id, target)
    else if (tab.path.startsWith(prefix)) moving.set(tab.id, target + tab.path.slice(path.length))
  }
  const taken = new Set(moving.values())
  const stale = tabs.value.filter(
    (tab) => tabMatchesScope(tab, targetHost, targetConnectionRev) && !moving.has(tab.id) && taken.has(tab.path),
  )
  const lost = stale.filter(isDirty)
  if (lost.length > 0) {
    const names = lost.map((tab) => tab.name).join(', ')
    emit('notice', t('files.droppedUnsavedReplaced', { names, target }), 'warning')
  }
  // A tab nobody has read was opened without reading, and its *name* is the
  // reason: an image goes to the preview, which fetches what it needs, and its
  // bytes are never decoded as text. A rename replaces the name and with it the
  // reason -- the file is the same file, and what it now claims to be is a guess
  // nothing has checked. So a tab that follows a rename to a name the editor
  // would hold is read at that name, and becomes whatever the hub says it is:
  // text to edit, or a file to download. Until the answer lands, `presentation`
  // keeps the unread tab out of the editor, which is what stops an empty
  // document from standing in front of bytes nobody read.
  //
  // Collected before the tabs are moved, because the first party that changes
  // the tab's name is the assignment below.
  const unread = tabs.value.flatMap((tab) => {
    const destination = moving.get(tab.id)
    if (destination === undefined) return []
    const renamed = tab.path === path ? name : tab.name
    if (tab.binary !== null || !wantsText(renamed, tab.size)) return []
    return [{ id: tab.id, path: destination }]
  })
  tabs.value = tabs.value
    .filter((tab) => !tabMatchesScope(tab, targetHost, targetConnectionRev) || moving.has(tab.id) || !taken.has(tab.path))
    .map((tab) => {
      const destination = moving.get(tab.id)
      if (destination === undefined) return tab
      return attachLiveText({ ...tab, path: destination, name: tab.path === path ? name : tab.name })
    })
  for (const tab of unread) void readRenamedTab(tab.id, tab.path)

  const activeTab = active.value
  if (activeTab && tabMatchesScope(activeTab, targetHost, targetConnectionRev)) {
    if (activePath.value === path) activePath.value = target
    else if (activePath.value?.startsWith(prefix)) {
      activePath.value = target + activePath.value.slice(path.length)
    }
  }

  // The rendered-or-source choice is keyed by path too, so it moves with the
  // file; otherwise a renamed Markdown file silently drops back to source.
  for (const [key, view] of [...markdownView]) {
    if (key === path) {
      markdownView.delete(key)
      markdownView.set(target, view)
    } else if (key.startsWith(prefix)) {
      markdownView.delete(key)
      markdownView.set(target + key.slice(path.length), view)
    }
  }
}

/** readRenamedTab reads the file a tab was opened on without reading, after a
 * rename gave it a name that asks to be decoded as text.
 *
 * The tab's session rather than its path identifies it, because what is being
 * filled in is the state of an editing session that followed the file. That
 * state is also what decides whether the answer is still wanted, and it is
 * checked before anything is written: only a tab that is still *unread* is
 * filled in. Two reads of one path can be in flight -- renamed to a text name,
 * renamed back to an image name, renamed to the text name again -- and the first
 * of them to land is what makes the tab editable. Letting a later answer replace
 * that would take the user's keystrokes with it and leave the tab reporting
 * itself saved against contents they never saw. The path is checked as well,
 * since a tab that has moved on names another file.
 *
 * What comes back replaces the contents, the observation, and the hub's
 * classification together, so the tab describes the file the hub read rather
 * than the name it was given. A hub that answers not_found leaves the tab as it
 * is: it says the file is not there, which the tab now shows as information,
 * and reopening it reports the same thing in the same words. */
async function readRenamedTab(id: number, path: string) {
  try {
    const tab = liveTab(id)
    const tabHost = tab?.hostId ?? host.value
    const tabConnRev = tab?.connectionRevision
    const contents = await readFile(path, tabHost)
    const live = liveTab(id)
    if (!live || live.path !== path || live.binary !== null || live.text !== live.saved) return
    if (live.connectionRevision !== tabConnRev) return
    initialEditorText.set(id, contents.text)
    tabs.value = tabs.value.map((t) =>
      t.id === id
        ? attachLiveText({
            ...t,
            text: contents.text,
            saved: contents.text,
            dirty: false,
            stamp: contents.stamp,
            binary: contents.binary,
          })
        : t,
    )
  } catch (err) {
    report(err, 'files.openFailed', { name: basename(path) })
  }
}

function renameTarget(entry: Entry, path: string) {
  if (loading.value || current.value === '') {
    emit('notice', t('files.renameDirReloading', { name: entry.name }), 'warning')
    return
  }
  const parentDir = dirname(path)
  const dirEntries = cachedChildren(tree, parentDir)
  if (dirEntries && !dirEntries.some((e) => e.name === entry.name)) {
    emit('notice', t('files.renameEntryMissing', { name: entry.name }), 'error')
    return
  }
  const targetHost = host.value
  const targetConnectionRev = tree.connectionRevision ?? currentHostConnRev(targetHost)
  const currentConnRev = currentHostConnRev(targetHost)
  if (
    tree.connectionRevision !== undefined &&
    currentConnRev !== undefined &&
    tree.connectionRevision !== currentConnRev
  ) {
    emit('notice', t('files.renameHostConfigChanged', { name: entry.name }), 'error')
    return
  }
  const name = window.prompt(t('files.renamePrompt'), entry.name)
  if (!name || name === entry.name) return
  const nowConnRev = currentHostConnRev(targetHost)
  if (
    targetConnectionRev !== undefined &&
    nowConnRev !== undefined &&
    targetConnectionRev !== nowConnRev
  ) {
    emit('notice', t('files.renameHostChangedDuringPrompt', { name: entry.name }), 'warning')
    return
  }
  const target = joinPath(dirname(path), name)
  renaming.begin(path, targetHost)
  void renameEntry(path, target, targetHost, targetConnectionRev)
    .then(() => {
      retargetTabs(path, target, name, targetHost, targetConnectionRev)
      const nowRev = currentHostConnRev(targetHost)
      if (
        targetConnectionRev !== undefined &&
        nowRev !== undefined &&
        nowRev !== targetConnectionRev
      ) {
        emit('notice', t('files.renamedOnPreviousConnection', { oldName: entry.name, newName: name }), 'info')
      } else if (host.value === targetHost && nowRev === targetConnectionRev) {
        return settleMutation(path, target, targetHost, targetConnectionRev)
      }
    })
    .then(() => {
      // The row the menu gave the keyboard back to is the one that just changed
      // its name, so the focus follows the entry it belongs to. Asked for by
      // path, because the row that now carries it is a different element.
      if (host.value === targetHost && currentHostConnRev(targetHost) === targetConnectionRev && focusIsNowhere()) {
        treeRef.value?.focusPath(target)
      }
    })
    .catch((err: unknown) => {
      if (err instanceof FileApiError && err.code === 'host_revision_conflict') {
        emit('notice', t('files.renameFailedHostConfigChanged', { name: entry.name }), 'error')
        return
      }
      report(err, 'files.renameFailedNamed', { name: entry.name })
    })
    .finally(() => renaming.end(path, targetHost))
}

async function deleteTarget(entry: Entry, path: string) {
  if (loading.value || current.value === '') {
    emit('notice', t('files.deleteDirReloading', { name: entry.name }), 'warning')
    return
  }
  const parentDir = dirname(path)
  const dirEntries = cachedChildren(tree, parentDir)
  if (dirEntries && !dirEntries.some((e) => e.name === entry.name)) {
    emit('notice', t('files.deleteEntryMissing', { name: entry.name }), 'error')
    return
  }
  const kind = entry.is_dir ? 'directory' : 'file'
  // Tabs for the entry and for anything it contains: a deleted directory takes
  // its open files with it, and unsaved edits among them are not recoverable.
  const prefix = `${path}/`
  const targetHost = host.value
  const targetConnectionRev = tree.connectionRevision ?? currentHostConnRev(targetHost)
  const currentConnRev = currentHostConnRev(targetHost)
  if (
    tree.connectionRevision !== undefined &&
    currentConnRev !== undefined &&
    tree.connectionRevision !== currentConnRev
  ) {
    emit('notice', t('files.deleteHostConfigChanged', { name: entry.name }), 'error')
    return
  }
  const doomed = tabs.value.filter(
    (tab) => tabMatchesScope(tab, targetHost, targetConnectionRev) && (tab.path === path || tab.path.startsWith(prefix)),
  )
  const unsaved = doomed.filter(isDirty)

  const promptKey = entry.is_dir ? 'files.deleteDirPrompt' : 'files.deleteFilePrompt'
  let question = t(promptKey, { name: entry.name })
  if (unsaved.length > 0) {
    const names = unsaved.map((tab) => tab.name).join(', ')
    question += `\n\n${t('files.deleteUnsavedWarning', { names })}`
  }
  if (!window.confirm(question)) {
    return
  }
  const promptConnRev = currentHostConnRev(targetHost)
  if (
    targetConnectionRev !== undefined &&
    promptConnRev !== undefined &&
    targetConnectionRev !== promptConnRev
  ) {
    emit('notice', t('files.deleteHostChangedDuringPrompt', { name: entry.name }), 'warning')
    return
  }

  // The manager does not let the deletes it sends race the saves it sends, and
  // this is where that is decided. The hub's last check and the rename that
  // installs a write are two adjacent system calls -- no filesystem primitive
  // replaces a name only if it still holds what was there -- so a write landing
  // between them puts the file back, while the delete's own answer says the file
  // is gone. Nothing can order another process's write against this delete; the
  // manager can at least refuse to order its own that way.
  //
  // Waiting by *path* rather than by the tabs this is about to close is the
  // whole of it. The writes that can cross this delete are the ones naming the
  // entry or anything under it, and a tab is not a reliable way to find them: a
  // write outlives the tab it came from, so a file saved and then closed before
  // the delete was confirmed has no tab left to be found by, and the write is
  // still travelling. The record is keyed by the path the write named, so the
  // path is what asks.
  //
  // The marker goes up before the wait rather than after it, so a save started
  // while the wait is on is refused by save() instead of joining the queue: the
  // wait is for what was already travelling, and a later write is a separate
  // question the marker answers directly.
  //
  // The wait is bounded by the writes it is waiting for and by nothing else --
  // there is no timeout on these requests anywhere in this client. A write that
  // never answers therefore leaves the delete unsent, with the entry still
  // listed, which is the truth; the alternative is a delete sent into a race it
  // cannot see.
  const neighbour = treeRef.value?.neighbourOf(path) ?? null
  const listing = current.value

  deleting.begin(path, targetHost)
  try {
    await saving.idle(path, targetHost)

    const currentConnectionRev = currentHostConnRev(targetHost)
    if (
      targetConnectionRev !== undefined &&
      currentConnectionRev !== undefined &&
      currentConnectionRev !== targetConnectionRev
    ) {
      emit(
        'notice',
        t('files.deleteHostChangedWaitingSaves', { name: entry.name }),
        'warning',
      )
      return
    }

    await deleteEntry(path, entry.is_dir, targetHost, targetConnectionRev)

    // The hub has answered that the entry is gone, and that is what the reads
    // still travelling need to know: one of them was granted before this delete
    // was sent, so it comes back with contents for a path that has been removed,
    // and it can land after the sweep below. The record is what makes that sweep
    // a rule rather than a moment. It is kept before the sweep rather than after,
    // because there is no await between the answer and this line: an answer that
    // arrives from here on finds it.
    getChanges(targetHost, targetConnectionRev).recordRemoval(path)

    // Filtered by path where the answer lands, not by the set captured before
    // the request: a tab opened while the delete travelled names a file that is
    // now gone, and would otherwise survive pointing at nothing. A tab renamed
    // out of the way during the flight no longer matches, and should survive.
    const removed = tabs.value.filter(
      (tab) => tabMatchesScope(tab, targetHost, targetConnectionRev) && (tab.path === path || tab.path.startsWith(prefix)),
    )
    // The warning named what was dirty when the user answered. A tab that
    // appeared or was edited while the delete travelled was not in it -- and
    // the file is gone by now, so it is said rather than asked.
    const warned = new Set(unsaved.map((tab) => tab.id))
    const unwarned = removed.filter((tab) => isDirty(tab) && !warned.has(tab.id))
    if (unwarned.length > 0) {
      const names = unwarned.map((tab) => tab.name).join(', ')
      emit('notice', t('files.unsavedWithDeleted', { names, name: entry.name }), 'warning')
    }

    tabs.value = tabs.value.filter(
      (tab) => !tabMatchesScope(tab, targetHost, targetConnectionRev) || (tab.path !== path && !tab.path.startsWith(prefix)),
    )
    if (!tabs.value.some((tab) => (activeTabId.value !== null ? tab.id === activeTabId.value : tab.path === activePath.value))) {
      const nextTab = tabs.value.length > 0 ? tabs.value[tabs.value.length - 1] : null
      activeTabId.value = nextTab ? nextTab.id : null
      activePath.value = nextTab ? nextTab.path : null
    }
    const currentConnectionRevAfter = currentHostConnRev(targetHost)
    if (
      targetConnectionRev !== undefined &&
      currentConnectionRevAfter !== undefined &&
      currentConnectionRevAfter !== targetConnectionRev
    ) {
      emit('notice', t('files.deletedOnPreviousConnection', { name: entry.name }), 'info')
    } else if (host.value === targetHost && currentConnectionRevAfter === targetConnectionRev) {
      await settleMutation(path, '', targetHost, targetConnectionRev)
    }
  } catch (err) {
    if (err instanceof FileApiError && err.code === 'host_revision_conflict') {
      emit('notice', t('files.deleteFailedHostConfigChanged', { name: entry.name }), 'error')
      return
    }
    report(err, 'files.deleteFailedNamed', { name: entry.name })
  } finally {
    deleting.end(path, targetHost)
    // The confirmation took the focus and the entry is gone, so the row that
    // stands where it did is what gets it. Left alone when the focus is somewhere
    // else -- that is the user having moved it on purpose -- and when the tree is
    // showing a different directory than the one this was measured in, which is
    // the same thing: a listing they opened while the delete waited for a write.
    if (
      host.value === targetHost &&
      currentHostConnRev(targetHost) === targetConnectionRev &&
      current.value === listing &&
      focusIsNowhere()
    ) {
      if (neighbour === null || !treeRef.value?.focusPath(neighbour)) {
        treeRef.value?.focusFirstRow()
      }
    }
  }
}

async function download(path: string, name: string) {
  const targetHost = host.value
  try {
    await saveDownload(path, name, targetHost, currentHostConnRev(targetHost))
  } catch (err) {
    report(err, 'files.downloadFailedNamed', { name })
  }
}

async function copyPathToClipboard(path: string) {
  const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined
  if (!clipboard && !isDesktop()) {
    emit(
      'notice',
      t('files.copyFailedSecureContext'),
      'warning',
    )
    return
  }
  try {
    await copyText(path)
  } catch {
    emit('notice', t('files.copyFailed'), 'warning')
  }
}

/** insertPath hands the terminal a path it can accept as literal text. */
function insertPath(path: string) {
  const text = quoteForShell(path)
  if (text === null) {
    emit('notice', t('files.pathHasControlChar'), 'warning')
    return
  }
  emit('insert-path', text, host.value)
}

function onMenuAction(action: string) {
  const target = menu.value
  closeMenu()
  if (!target) return
  switch (action) {
    case 'new-file':
      void createHere(false)
      break
    case 'new-dir':
      void createHere(true)
      break
    case 'rename':
      renameTarget(target.entry, target.path)
      break
    case 'delete':
      void deleteTarget(target.entry, target.path)
      break
    case 'download':
      void download(target.path, target.entry.name)
      break
    case 'copy-path':
      void copyPathToClipboard(target.path)
      break
    case 'insert-path':
      insertPath(target.path)
      break
  }
}

function openMenu(event: MouseEvent, entry: Entry, path: string, opener: HTMLElement | null) {
  menu.value = { ...anchorFor(event, opener), entry, path, opener }
}

/** anchorFor is where a menu for this event should open.
 *
 * A press carries the pointer's own position, and the menu belongs there. A
 * contextmenu the browser raised for the keyboard -- Shift+F10, or the menu key
 * on a focused row -- carries no pointer at all: what it reports is the origin,
 * or wherever the mouse was last left, and a menu opened at either is a menu the
 * user has to go looking for. The row that raised it is the anchor in that case,
 * and the test is whether the event's position is inside the row: a press on the
 * row is inside by construction, so anything else is a position that does not
 * describe this press. */
function anchorFor(event: MouseEvent, opener: HTMLElement | null): { x: number; y: number } {
  if (opener === null) return { x: event.clientX, y: event.clientY }
  const box = opener.getBoundingClientRect()
  const inside =
    event.clientX >= box.left &&
    event.clientX <= box.right &&
    event.clientY >= box.top &&
    event.clientY <= box.bottom
  if (inside) return { x: event.clientX, y: event.clientY }
  // Under the row rather than over it, which is where a press on it would put a
  // menu and where the entry stays visible while the menu is up.
  return { x: box.left + 8, y: box.bottom }
}

/** focusIsNowhere reports whether the focus is on nothing in particular, which
 * is where removing the element that held it leaves it: the browser moves it to
 * the document body, and a keyboard user starts over from there.
 *
 * It is the condition for putting it back, rather than an unconditional restore:
 * a focus that is somewhere else is one the user moved on purpose, and a manager
 * that took it back would be worse than the gap it closes. */
function focusIsNowhere(): boolean {
  const active = document.activeElement
  return active === null || active === document.body || active === document.documentElement
}

/** closeMenu dismisses the menu, and hands the keyboard back to the row it was
 * opened from.
 *
 * The menu takes the focus when it opens, so it has to give it back: closing it
 * without that leaves the focus nowhere, and a keyboard user who opened it from
 * a row has to walk back to that row through every control between. The row may
 * be gone by now -- the action just taken may have deleted or renamed it -- in
 * which case there is nothing to focus and the browser's own default stands.
 *
 * preventScroll because a dismissal is not a navigation: the row is where the
 * user left it, and focusing it must not drag the tree back to it. */
function closeMenu() {
  const opener = menu.value?.opener ?? null
  menu.value = null
  if (opener !== null && opener.isConnected) opener.focus({ preventScroll: true })
}

function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || menu.value !== null) return
  // The editor handles Escape itself without stopping propagation -- closing its
  // search panel, for instance -- so an Escape aimed at the editor must not also
  // close the whole manager.
  const target = event.target
  if (target instanceof HTMLElement && target.closest('.code-editor') !== null) return
  requestClose()
}

watch(
  () => props.hostId,
  (newHostId) => {
    // Reset file tree browsing for the new host, but preserve open tabs (drafts).
    closeMenu()
    const nextHost = newHostId ?? 'local'
    const nextConnRev = currentHostConnRev(nextHost)
    resetTreeState(tree, nextHost, nextConnRev)
    current.value = ''
    failure.value = null
    navError.value = null
    loading.value = true
    void startDirectory()
  },
)

onMounted(() => {
  document.addEventListener('keydown', onKeydown)
  unlistenLocale = onLocaleChange((locale) => {
    currentLocale.value = locale
  })
  void startDirectory()
})
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown)
  unlistenLocale?.()
})

defineExpose({
  hasUnsavedChanges: () => dirty.value,
  discardHostDrafts,
  tabs,
  activeTabId,
  activePath,
  openFile,
  deleteTarget,
  save,
  reconcile,
})
</script>

<template>
  <div class="fm" @click.self="closeMenu()">
    <header class="fm__bar">
      <button
        class="fm__btn fm__btn--icon"
        type="button"
        :title="t('files.goToParent')"
        :aria-label="t('files.goToParent')"
        :disabled="current === '/' || current === ''"
        @click="goTo(dirname(current))"
      >↑</button>
      <span class="fm__host" :title="t('files.hostTitle', { name: hostName || hostId || 'local' })">{{ hostName || hostId || 'local' }}</span>
      <span class="fm__path" :title="current">{{ current || '…' }}</span>
      <button class="fm__btn" type="button" :title="t('files.newFile')" :disabled="current === ''" @click="createHere(false)">{{ t('files.newFileShort') }}</button>
      <button class="fm__btn" type="button" :title="t('files.newFolder')" :disabled="current === ''" @click="createHere(true)">{{ t('files.newFolderShort') }}</button>
      <button class="fm__btn fm__btn--icon" type="button" :title="t('files.reloadDirectory')" :aria-label="t('files.reloadDirectory')" @click="refreshCurrent">↻</button>
      <button class="fm__btn fm__btn--close" type="button" :title="t('common.close')" :aria-label="t('common.close')" @click="requestClose">✕</button>
    </header>

    <div class="fm__body">
      <aside ref="listingRef" class="fm__tree" tabindex="-1" :aria-label="t('files.title')">
        <p v-if="loading" class="fm__state">{{ t('common.loading') }}</p>
        <p v-else-if="displayFailure" class="fm__state fm__state--error" role="alert">{{ displayFailure }}</p>
        <template v-else>
          <p v-if="displayNavError" class="fm__nav-error" role="alert">
            <span>{{ displayNavError }}</span>
            <button class="fm__nav-dismiss" type="button" :aria-label="t('common.dismiss')" @click="navError = null">
              ×
            </button>
          </p>
          <FileTree
            ref="treeRef"
            :path="current"
            :state="tree"
            :current="current"
            @open="openFile"
            @select="goTo"
            @toggle="toggleDirectory"
            @context="openMenu"
          />
        </template>
      </aside>

      <section class="fm__viewer">
        <EditorTabs
          ref="tabsRef"
          :files="tabs"
          :active="activePath"
          :active-id="activeTabId"
          @select="(path, id) => { activePath = path; activeTabId = id ?? null }"
          @close="(path, id) => closeTab(path, id)"
        />

        <div v-if="!active" class="fm__state">{{ t('files.selectFilePrompt') }}</div>

        <template v-else>
          <div class="fm__actions">
            <button
              class="fm__btn"
              type="button"
              :disabled="!canSaveActive"
              :title="saveButtonTitle"
              @click="save(false)"
            >{{ t('common.save') }}</button>
            <button
              v-if="active && !active.binary"
              class="fm__btn"
              type="button"
              :title="t('files.reconcileTitle')"
              @click="reconcile(active.id)"
            >{{ t('files.reconcile') }}</button>
            <button
              v-if="preview === 'markdown'"
              class="fm__btn"
              type="button"
              @click="toggleMarkdownView(active)"
            >{{ activeIsMarkdownSource ? t('files.previewMarkdown') : t('files.sourceMarkdown') }}</button>
            <span class="fm__spacer"></span>
            <span v-if="isDirty(active)" class="fm__dirty" role="status">{{ t('files.dirtyIndicator') }}</span>
          </div>

          <div v-if="hostRemoved" class="fm__removed-banner" role="status">
            {{ t('files.hostRemovedBanner') }}
          </div>
          <div v-else-if="revisionStale" class="fm__stale-banner" role="status">
            {{ t('files.revisionConflictBanner') }}
          </div>
          <div v-else-if="replacementUnsupported" class="fm__unsupported-banner" role="status">
            {{ t('files.overwriteUnavailable') }}: {{ t('files.overwriteUnavailableTitle') }}
          </div>

          <!--
            The panel the tab strip's tabs label: role="tabpanel" and the id of
            the tab that is selected, which is the other half of the tablist
            contract the strip declares. It is a tab stop of its own because it
            scrolls -- a scrollable region has to be reachable without a pointer
            -- and because the editor inside it is reached through it.
          -->
          <div
            :id="panelElementId"
            class="fm__content"
            role="tabpanel"
            tabindex="0"
            :aria-labelledby="active ? tabElementId(active.id) : undefined"
          >
            <template v-if="active">
              <ImagePreview
                v-if="preview === 'image'"
                :path="active.path"
                @notice="(text, level) => emit('notice', text, level)"
                @too-large="onImageTooLarge"
                @download="download(active.path, active.name)"
              />
              <MarkdownPreview
                v-else-if="preview === 'markdown' && !activeIsMarkdownSource"
                :source="active.text"
              />
              <div v-else-if="!editorVisible" class="fm__info">
                <p class="fm__state">{{ t('files.notShownMessage', { name: active.name, reason: notShown }) }}</p>
                <p class="fm__meta">{{ formatSize(active.size) }} · {{ active.path }}</p>
                <button class="fm__btn" type="button" @click="download(active.path, active.name)">
                  {{ t('files.download') }}
                </button>
              </div>
            </template>

            <!--
              One editor per open file, all of them mounted, only the active one
              shown. Keyed by the editing session rather than by the path, so a
              rename keeps the instance (and its undo history) instead of
              rebuilding it under the new name.

              Keeping the others mounted is the point. The editor owns its own
              history, and history does not survive being destroyed and
              rebuilt -- so an editor that were unmounted whenever the user
              looked at another tab would lose the undo stack of every file they
              switched away from, which is exactly when they reach for it.
            -->
            <div
              v-for="tab in editorTabs"
              v-show="tab.id === active?.id && editorVisible"
              :key="tab.id"
              class="fm__editor"
            >
              <CodeEditor
                :ref="(el) => setEditorRef(tab.id, el)"
                :model-value="initialEditorText.get(tab.id) ?? tab.saved"
                :saved-value="tab.saved"
                :active="tab.id === active?.id && editorVisible"
                @dirty-change="(d) => onTabDirtyChange(tab.id, d)"
              />
            </div>
          </div>
        </template>
      </section>
    </div>

    <FileContextMenu
      v-if="menu"
      :x="menu.x"
      :y="menu.y"
      :name="menu.entry.name"
      :is-dir="menu.entry.is_dir"
      @new-file="onMenuAction('new-file')"
      @new-dir="onMenuAction('new-dir')"
      @rename="onMenuAction('rename')"
      @delete="onMenuAction('delete')"
      @download="onMenuAction('download')"
      @copy-path="onMenuAction('copy-path')"
      @insert-path="onMenuAction('insert-path')"
      @close="closeMenu"
    />
  </div>
</template>

<style scoped>
.fm {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--app-bg);
  border-top: 1px solid var(--th-border);
}

.fm__bar {
  display: flex;
  gap: 6px;
  align-items: center;
  padding: 6px 8px;
  background: var(--th-surface);
  border-bottom: 1px solid var(--th-border);
}

.fm__host {
  padding: 2px 6px;
  color: var(--th-accent, #60a5fa);
  background: var(--th-raised);
  border: 1px solid var(--th-border);
  border-radius: 4px;
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
}

.fm__path {
  flex: 1;
  overflow: hidden;
  color: var(--th-text-mid);
  font-family: var(--app-code-font);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.fm__btn {
  padding: 3px 8px;
  color: var(--th-text-hi);
  font-size: 12px;
  background: var(--th-raised);
  border: 1px solid var(--th-border);
  border-radius: 4px;
  cursor: pointer;
}

.fm__btn:disabled {
  color: var(--th-text-lo);
  cursor: default;
}

.fm__btn--close:hover {
  color: var(--th-danger);
}

.fm__body {
  display: flex;
  flex: 1;
  min-height: 0;
}

.fm__tree {
  width: 280px;
  min-width: 180px;
  overflow: auto;
  border-right: 1px solid var(--th-border);
}

.fm__viewer {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}

.fm__actions {
  display: flex;
  gap: 6px;
  align-items: center;
  padding: 6px 8px;
  border-bottom: 1px solid var(--th-border);
}

.fm__spacer {
  flex: 1;
}

.fm__dirty {
  color: var(--th-warning);
  font-size: 11px;
}

.fm__content {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

/* A hidden editor is out of the flow, so the visible one fills the viewer. */
.fm__editor {
  height: 100%;
}

.fm__state {
  margin: 10px;
  color: var(--th-text-mid);
  font-size: 12px;
}

.fm__state--error {
  color: var(--th-danger);
}

/* A refused navigation is reported next to the listing, not in place of it. */
.fm__nav-error {
  display: flex;
  gap: 6px;
  align-items: flex-start;
  margin: 6px 8px;
  padding: 6px 8px;
  color: var(--th-warning);
  font-size: 11px;
  border: 1px solid var(--th-warning);
  border-radius: 4px;
}

.fm__nav-dismiss {
  margin-left: auto;
  color: var(--th-text-mid);
  font-size: 12px;
  line-height: 1;
  background: none;
  border: none;
  cursor: pointer;
}

.fm__info {
  padding: 8px;
}

.fm__meta {
  margin: 0 10px;
  color: var(--th-text-lo);
  font-family: var(--app-code-font);
  font-size: 11px;
}

.fm__removed-banner,
.fm__stale-banner,
.fm__unsupported-banner {
  padding: 6px 10px;
  background: var(--th-bg-alt, #2d261e);
  color: var(--th-warning, #e6a23c);
  border-bottom: 1px solid var(--th-warning, #e6a23c);
  font-size: 11px;
}
</style>
