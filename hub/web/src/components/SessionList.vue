<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Session } from '../api'
import { buildSubtitleMap, rowLabel } from '../sessionSubtitle'
import { notify } from '../toasts'
import {
  applyOrder,
  loadOrder,
  saveOrder,
  type OrderMode,
  type OrderState,
} from '../ordering'
import { getLocale, onLocaleChange, t, type SupportedLocale } from '../i18n/index'
import { proxyFailureText } from '../hostErrors'

const props = withDefaults(
  defineProps<{
    sessions: Session[]
    error: string
    selected: string | null
    /** Sessions with terminal output in the last few seconds. */
    active: Record<string, boolean>
    creating?: boolean
    hostId?: string
    hostName?: string
    stale?: boolean
  }>(),
  {
    creating: false,
    hostId: 'local',
    stale: false,
  },
)

const emit = defineEmits<{
  (e: 'select', name: string): void
  (e: 'create'): void
  (e: 'rename', oldName: string, newName: string): void
  (e: 'kill', name: string): void
  (e: 'bulkKill', names: string[]): void
  (e: 'bulk-kill', names: string[]): void
  (e: 'retry'): void
  (e: 'repair'): void
}>()

// --- Ordering (manual mode persists per browser) ---

const order = ref<OrderState>(loadOrder(props.hostId))

watch(
  () => props.hostId,
  (newHost) => {
    order.value = loadOrder(newHost)
  },
)

function setMode(mode: OrderMode): void {
  order.value = { ...order.value, mode }
  saveOrder(order.value, props.hostId)
}

const ordered = computed(() => applyOrder(props.sessions, order.value))

// Subtitles are derived once per session list rather than per render, and only
// for sessions that actually have something to show, so a row without a summary
// renders no subtitle element at all. buildSubtitleMap keys the result on a
// null-prototype object, because session names are user-controlled.
const subtitles = computed(() => buildSubtitleMap(props.sessions))

// Keep stored entries consistent with reality: sessions that disappeared
// (killed anywhere) are pruned from the saved state.
watch(
  () => props.sessions,
  (sessions) => {
    const names = new Set(sessions.map((s) => s.name))
    const order2 = [...new Set(order.value.order.filter((n) => names.has(n)))]
    const pinned2 = [...new Set(order.value.pinned.filter((n) => names.has(n)))]
    if (order2.length !== order.value.order.length || pinned2.length !== order.value.pinned.length) {
      order.value = { ...order.value, order: order2, pinned: pinned2 }
      saveOrder(order.value, props.hostId)
    }
  },
)

const pinnedSet = computed(() => new Set(order.value.pinned))

function isPinned(name: string): boolean {
  return pinnedSet.value.has(name)
}

// Pinning is a flag plus "move to the very front", so a freshly pinned
// session visibly jumps to the top of the pinned group. Unpinning only clears
// the flag: rewriting order[] there too would drop the session's entry
// entirely, and applyOrder ranks unknown names last — so unpinning would fling
// a hand-placed session to the bottom of the list instead of leaving it put.
function togglePin(name: string): void {
  const pinned = order.value.pinned.filter((n) => n !== name)
  if (isPinned(name)) {
    order.value = { ...order.value, pinned }
  } else {
    pinned.push(name)
    order.value = {
      ...order.value,
      order: [name, ...order.value.order.filter((n) => n !== name)],
      pinned,
    }
  }
  saveOrder(order.value, props.hostId)
}

// --- Drag reorder (manual mode only) ---

const dragName = ref<string | null>(null)
const dragOverName = ref<string | null>(null)

const vFocus = {
  mounted: (el: HTMLElement) => el.focus(),
}

function onDragStart(name: string, ev: DragEvent): void {
  dragName.value = name
  // Some browsers refuse to start a drag without payload data.
  ev.dataTransfer?.setData('text/plain', name)
  if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'move'
}

function onDragOver(target: string): void {
  if (!dragName.value || dragName.value === target) return
  if (isPinned(dragName.value) !== isPinned(target)) return
  dragOverName.value = target
}

function onDrop(target: string): void {
  const name = dragName.value
  dragName.value = null
  dragOverName.value = null
  if (!name || name === target) return
  if (isPinned(name) !== isPinned(target)) return
  const list = ordered.value.map((s) => s.name)
  const from = list.indexOf(name)
  const to = list.indexOf(target)
  if (from < 0 || to < 0) return
  list.splice(to, 0, ...list.splice(from, 1))
  order.value = { ...order.value, order: list }
  saveOrder(order.value, props.hostId)
}

// Dragging is convenient with a pointer, but must not be the only way to
// reorder. These controls move within the pinned or unpinned group because
// pinning deliberately fixes the group boundary. Eligibility is precomputed in
// one O(N) pass rather than filtering per row on every render.
const moveEligibility = computed(() => {
  const map: Record<string, { up: boolean; down: boolean }> = Object.create(null)
  const pinnedGroup: string[] = []
  const unpinnedGroup: string[] = []
  for (const s of ordered.value) {
    if (pinnedSet.value.has(s.name)) {
      pinnedGroup.push(s.name)
    } else {
      unpinnedGroup.push(s.name)
    }
  }
  for (const group of [pinnedGroup, unpinnedGroup]) {
    for (let i = 0; i < group.length; i++) {
      map[group[i]] = { up: i > 0, down: i < group.length - 1 }
    }
  }
  return map
})

function canMove(name: string, delta: -1 | 1): boolean {
  const entry = moveEligibility.value[name]
  if (!entry) return false
  return delta === -1 ? entry.up : entry.down
}

function moveBy(name: string, delta: -1 | 1): void {
  if (!canMove(name, delta)) return
  const pinned = isPinned(name)
  const group = ordered.value.filter((s) => isPinned(s.name) === pinned)
  const index = group.findIndex((s) => s.name === name)
  const target = group[index + delta].name
  const list = ordered.value.map((s) => s.name)
  const from = list.indexOf(name)
  const to = list.indexOf(target)
  ;[list[from], list[to]] = [list[to], list[from]]
  order.value = { ...order.value, order: list }
  saveOrder(order.value, props.hostId)
}

// --- Select mode (batch management) ---

const selecting = ref(false)
const checked = ref(new Set<string>())
const confirmingBulk = ref(false)

function toggleSelectMode(): void {
  selecting.value = !selecting.value
  checked.value = new Set()
  confirmingBulk.value = false
}

function toggleCheck(name: string): void {
  const next = new Set(checked.value)
  if (next.has(name)) {
    next.delete(name)
  } else {
    next.add(name)
  }
  checked.value = next
}

function confirmBulkKill(): void {
  if (checked.value.size === 0) return
  emit('bulkKill', [...checked.value])
  selecting.value = false
  checked.value = new Set()
  confirmingBulk.value = false
}

// --- Rename ---

const renaming = ref<string | null>(null)
const renameDraft = ref('')

function startRename(name: string): void {
  renaming.value = name
  renameDraft.value = name
}

function validateSessionName(name: string, oldName: string): string | null {
  if (!name) return t('sessions.nameEmpty')
  if ([...name].length > 64) return t('sessions.nameTooLong')
  if (/[\u0000-\u001F\u007F-\u009F]/.test(name)) return t('sessions.nameControlChars')
  if (/[:./\\：．;；]/.test(name)) return t('sessions.nameReservedChars')
  if (props.sessions.some((s) => s.name === name && s.name !== oldName)) return t('sessions.nameInUse')
  return null
}

function submitRename(oldName: string): void {
  const name = renameDraft.value.trim()
  if (name === oldName) {
    renaming.value = null
    return
  }
  const err = validateSessionName(name, oldName)
  if (err) {
    notify('error', err)
    return
  }
  renaming.value = null
  // Carry the stored position and pin under BOTH names until the server has
  // ruled: the hub may reject the new name (a reserved or full-width
  // character), and replacing the entry outright would leave it pointing at a
  // name that never exists — the pruning watcher would then drop it, silently
  // losing the session's manual position and pin. Holding both adjacent lets
  // the watcher prune whichever name loses, so the survivor keeps the slot
  // either way. A name that already belongs to another live session is not
  // added: the rename cannot succeed, and that session owns its own slot.
  const taken = props.sessions.some((s) => s.name === name)
  const carry = (n: string): string[] => (n === oldName && !taken ? [oldName, name] : [n])
  order.value = {
    ...order.value,
    order: order.value.order.flatMap(carry),
    pinned: order.value.pinned.flatMap(carry),
  }
  saveOrder(order.value, props.hostId)
  emit('rename', oldName, name)
}

// --- Single kill (with confirm) ---

const confirmingKill = ref<string | null>(null)

function requestKill(name: string): void {
  confirmingKill.value = name
}

function confirmKill(): void {
  if (confirmingKill.value === null) return
  emit('kill', confirmingKill.value)
  confirmingKill.value = null
}

// Prune batch selection, active confirmation, and rename draft when sessions disappear
watch(
  () => props.sessions,
  (sessions) => {
    const names = new Set(sessions.map((s) => s.name))
    if (checked.value.size > 0) {
      const nextChecked = new Set([...checked.value].filter((n) => names.has(n)))
      if (nextChecked.size !== checked.value.size) {
        checked.value = nextChecked
      }
    }
    if (confirmingKill.value !== null && !names.has(confirmingKill.value)) {
      confirmingKill.value = null
    }
    if (renaming.value !== null && !names.has(renaming.value)) {
      renaming.value = null
    }
  },
)

const manualMode = computed(() => order.value.mode === 'manual')
const isRepairable = computed(() => props.hostId !== 'local' && (props.stale || !!props.error))

const currentLocale = ref<SupportedLocale>(getLocale())
let unlistenLocale: (() => void) | null = null

onMounted(() => {
  unlistenLocale = onLocaleChange((locale) => {
    currentLocale.value = locale
  })
})

onBeforeUnmount(() => {
  unlistenLocale?.()
})

function formatSessionListError(err: string): string {
  const proxyText = proxyFailureText(err)
  if (proxyText) return proxyText
  if (err.includes('host_unavailable')) {
    if (err.includes(':')) {
      const diag = err.slice(err.indexOf(':') + 1).trim()
      return t('sessions.hostUnavailableDiag', { diagnostic: diag })
    }
    return t('sessions.hostUnavailable')
  }
  if (err.includes('host_not_found')) {
    return t('terminal.hostNotFoundNotice')
  }
  if (err.includes('host_revision_conflict')) {
    return t('errors.host_revision_conflict')
  }
  if (err.includes('tmux_unavailable')) {
    return t('errors.tmux_unavailable')
  }
  if (err.includes('ssh authentication failed') || err.includes('untrusted_host_key')) {
    return t('sessions.hostUnavailableDiag', { diagnostic: err })
  }
  return t('sessions.listFailedWithDiagnostic', { diagnostic: err })
}

const displayError = computed(() => {
  void currentLocale.value
  if (!props.error) return ''
  return formatSessionListError(props.error)
})

const displayStaleMsg = computed(() => {
  void currentLocale.value
  if (props.error) {
    return formatSessionListError(props.error)
  }
  return t('sessions.cachedSessionsOffline')
})

function getRowLabel(name: string, subtitle?: string | null): string {
  void currentLocale.value
  if (subtitle) {
    return t('sessions.rowLabelWithSubtitle', { name, subtitle })
  }
  return t('sessions.rowLabel', { name })
}
</script>

<template>
  <div class="session-list">
    <button class="session-list__create-btn" type="button" :disabled="creating" @click="emit('create')">
      {{ creating ? t('sessions.creating') : t('sessions.newSessionBtn') }}
    </button>

    <div v-if="!selecting" class="session-list__toolbar">
      <div class="session-list__modes" role="group" :aria-label="t('sessions.sortMode')">
        <button
          class="session-list__mode"
          type="button"
          :class="{ 'session-list__mode--on': !manualMode }"
          :aria-pressed="!manualMode"
          @click="setMode('default')"
        >{{ t('common.default') }}</button>
        <button
          class="session-list__mode"
          type="button"
          :class="{ 'session-list__mode--on': manualMode }"
          :aria-pressed="manualMode"
          @click="setMode('manual')"
        >{{ t('common.manual') }}</button>
      </div>
      <button
        class="session-list__tool"
        type="button"
        :title="t('sessions.batchActions')"
        :aria-label="t('sessions.batchActions')"
        :aria-pressed="selecting"
        @click="toggleSelectMode"
      >{{ t('common.select') }}</button>
    </div>

    <div v-if="error && sessions.length === 0" class="session-list__error" role="alert" aria-live="polite">
      <span>{{ displayError }}</span>
      <button class="session-list__btn" type="button" @click="emit('retry')">{{ t('common.retry') }}</button>
      <button v-if="isRepairable" class="session-list__btn session-list__btn--repair" type="button" @click="emit('repair')">{{ t('sessions.editHost') }}</button>
    </div>

    <div v-else-if="sessions.length === 0" class="session-list__empty" role="status">
      {{ t('sessions.noSessionsCreate') }}
    </div>

    <template v-else>
      <div v-if="stale || error" class="session-list__stale" role="status" aria-live="polite">
        <span class="session-list__stale-badge">{{ t('sessions.staleBadge') }}</span>
        <span class="session-list__stale-msg">{{ displayStaleMsg }}</span>
        <button class="session-list__btn" type="button" @click="emit('retry')">{{ t('common.retry') }}</button>
        <button v-if="isRepairable" class="session-list__btn session-list__btn--repair" type="button" @click="emit('repair')">{{ t('sessions.editHost') }}</button>
      </div>

      <ul class="session-list__items" :class="{ 'session-list__items--stale': stale || !!error }">
      <li
        v-for="s in ordered"
        :key="s.name"
        class="session-list__row"
        :class="{
          'session-list__row--selected': s.name === selected && !selecting,
          'session-list__row--checked': checked.has(s.name),
          'session-list__row--active': active[s.name] && s.name !== selected,
          'session-list__row--drag-over': dragOverName === s.name && dragName !== s.name,
        }"
        :draggable="manualMode && renaming !== s.name"
        tabindex="0"
        :aria-label="getRowLabel(s.name, subtitles[s.name])"
        :aria-current="s.name === selected && !selecting ? 'true' : undefined"
        @click="selecting ? toggleCheck(s.name) : emit('select', s.name)"
        @keydown.enter.self="selecting ? toggleCheck(s.name) : emit('select', s.name)"
        @keydown.space.self.prevent="selecting ? toggleCheck(s.name) : emit('select', s.name)"
        @dragstart="manualMode && onDragStart(s.name, $event)"
        @dragover.prevent="onDragOver(s.name)"
        @dragleave="dragOverName === s.name && (dragOverName = null)"
        @drop.prevent="onDrop(s.name)"
        @dragend="dragName = null; dragOverName = null"
      >
        <div v-if="renaming === s.name" class="session-list__rename" @click.stop>
          <input
            v-focus
            v-model="renameDraft"
            type="text"
            class="session-list__input"
            :aria-label="t('sessions.rename')"
            @keyup.enter="submitRename(s.name)"
            @keyup.esc="renaming = null"
          />
          <button class="session-list__btn" type="button" @click="submitRename(s.name)">{{ t('common.ok') }}</button>
          <button class="session-list__btn" type="button" :aria-label="t('common.cancel')" @click="renaming = null">{{ t('common.cancel') }}</button>
        </div>

        <template v-else>
          <div class="session-list__row-main">
            <input
              v-if="selecting"
              type="checkbox"
              class="session-list__check"
              :checked="checked.has(s.name)"
              :aria-label="t('sessions.selectSession', { name: s.name })"
              tabindex="-1"
              @click.stop
              @change="toggleCheck(s.name)"
            />
            <span v-if="isPinned(s.name)" class="session-list__pin-mark" :title="t('sessions.pin')">★</span>
            <span class="session-list__name">{{ s.name }}</span>
            <span class="session-list__actions" @click.stop>
              <button
                v-if="manualMode"
                class="session-list__icon-btn"
                type="button"
                :title="isPinned(s.name) ? t('sessions.unpin') : t('sessions.pinToTop', { name: s.name })"
                :aria-label="isPinned(s.name) ? t('sessions.unpin') : t('sessions.pinToTop', { name: s.name })"
                :aria-pressed="isPinned(s.name)"
                @click="togglePin(s.name)"
              ><span aria-hidden="true">{{ isPinned(s.name) ? '★' : '☆' }}</span></button>
              <button
                v-if="manualMode"
                class="session-list__icon-btn"
                type="button"
                :title="t('sessions.moveUp', { name: s.name })"
                :aria-label="t('sessions.moveUp', { name: s.name })"
                :disabled="!canMove(s.name, -1)"
                @click="moveBy(s.name, -1)"
              ><span aria-hidden="true">↑</span></button>
              <button
                v-if="manualMode"
                class="session-list__icon-btn"
                type="button"
                :title="t('sessions.moveDown', { name: s.name })"
                :aria-label="t('sessions.moveDown', { name: s.name })"
                :disabled="!canMove(s.name, 1)"
                @click="moveBy(s.name, 1)"
              ><span aria-hidden="true">↓</span></button>
              <button
                class="session-list__icon-btn"
                type="button"
                :title="t('sessions.rename')"
                :aria-label="t('sessions.renameSession', { name: s.name })"
                @click="startRename(s.name)"
              ><span aria-hidden="true">✎</span></button>
              <button
                class="session-list__icon-btn session-list__icon-btn--danger"
                type="button"
                :title="t('sessions.kill')"
                :aria-label="t('sessions.kill')"
                @click="requestKill(s.name)"
              ><span aria-hidden="true">✕</span></button>
            </span>
          </div>
          <div v-if="subtitles[s.name]" class="session-list__subtitle">
            {{ subtitles[s.name] }}
          </div>
        </template>
      </li>
    </ul>
    </template>

    <div v-if="selecting" class="session-list__batch" role="region" :aria-label="t('sessions.batchActions')">
      <template v-if="!confirmingBulk">
        <span class="session-list__batch-count">{{ t('sessions.selectedCount', { count: checked.size }) }}</span>
        <button
          class="session-list__btn session-list__btn--danger"
          type="button"
          :disabled="checked.size === 0"
          @click="confirmingBulk = true"
        >{{ t('sessions.kill') }}</button>
        <button class="session-list__btn" type="button" @click="toggleSelectMode">{{ t('common.cancel') }}</button>
      </template>
      <template v-else>
        <span>{{ t('sessions.bulkKillConfirmHost', { count: checked.size, host: hostName || hostId }) }}</span>
        <button class="session-list__btn session-list__btn--danger" type="button" @click="confirmBulkKill">{{ t('sessions.kill') }}</button>
        <button class="session-list__btn" type="button" @click="confirmingBulk = false">{{ t('common.cancel') }}</button>
      </template>
    </div>

    <div v-else-if="confirmingKill" class="session-list__confirm" role="alertdialog" :aria-label="t('sessions.confirmTermination')">
      <span>{{ t('sessions.killSessionConfirm', { name: confirmingKill, host: hostName || hostId }) }}</span>
      <button class="session-list__btn session-list__btn--danger" type="button" @click="confirmKill">{{ t('sessions.kill') }}</button>
      <button class="session-list__btn" type="button" @click="confirmingKill = null">{{ t('common.cancel') }}</button>
    </div>
  </div>
</template>

<style scoped>
.session-list {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  height: 100%;
}
.session-list__create-btn {
  background: var(--th-raised);
  color: var(--th-text-hi);
  border: 1px solid var(--th-border);
  border-radius: 4px;
  padding: 0.4rem 0.6rem;
  font-size: 0.85rem;
  cursor: pointer;
  white-space: nowrap;
}
.session-list__create-btn:hover {
  border-color: var(--th-accent);
}
.session-list__toolbar {
  display: flex;
  align-items: center;
  gap: 0.4rem;
}
.session-list__modes {
  display: inline-flex;
  border: 1px solid var(--th-border);
  border-radius: 4px;
  overflow: hidden;
}
.session-list__mode {
  background: none;
  border: none;
  color: var(--th-text-lo);
  font-size: 0.72rem;
  padding: 0.2rem 0.5rem;
  cursor: pointer;
}
.session-list__mode--on {
  background: var(--th-raised);
  color: var(--th-text-hi);
}
.session-list__tool {
  margin-left: auto;
  background: none;
  border: 1px solid var(--th-border);
  border-radius: 4px;
  color: var(--th-text-mid);
  font-size: 0.72rem;
  padding: 0.2rem 0.5rem;
  cursor: pointer;
}
.session-list__tool:hover {
  color: var(--th-text-hi);
  border-color: var(--th-text-lo);
}
.session-list__input {
  flex: 1;
  min-width: 0;
  background: var(--app-bg);
  color: var(--th-text-hi);
  border: 1px solid var(--th-border);
  border-radius: 4px;
  padding: 0.3rem 0.5rem;
  font-family: var(--app-code-font);
  font-size: 0.8rem;
  /* The fixed control height leaves no room for vertical padding. */
  padding-top: 0;
  padding-bottom: 0;
}
.session-list__btn {
  background: var(--th-raised);
  color: var(--th-text-hi);
  border: 1px solid var(--th-border);
  border-radius: 4px;
  padding: 0.3rem 0.6rem;
  font-size: 0.8rem;
  cursor: pointer;
  white-space: nowrap;
}
.session-list__btn:hover {
  border-color: var(--th-text-lo);
}
.session-list__btn:disabled {
  opacity: 0.4;
  cursor: default;
}
.session-list__btn--danger {
  border-color: var(--th-danger);
  color: var(--th-danger);
}
.session-list__error {
  color: var(--th-danger);
  font-size: 0.8rem;
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.session-list__stale {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0.25rem 0.4rem;
  background: rgba(234, 179, 8, 0.12);
  border: 1px solid var(--th-warning, #eab308);
  border-radius: 4px;
  font-size: 0.75rem;
  color: var(--th-warning, #eab308);
}
.session-list__stale-badge {
  font-weight: 600;
  text-transform: uppercase;
  font-size: 0.65rem;
  padding: 0.1rem 0.3rem;
  border-radius: 3px;
  background: var(--th-warning, #eab308);
  color: #000;
}
.session-list__stale-msg {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.session-list__btn--repair {
  border-color: var(--th-warning, #eab308);
  color: var(--th-warning, #eab308);
}
.session-list__items--stale {
  opacity: 0.75;
}
.session-list__empty {
  color: var(--th-text-lo);
  font-size: 0.85rem;
}
.session-list__items {
  list-style: none;
  margin: 0;
  padding: 0;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1;
  min-height: 0;
}
/* Two-line card: name row over meta row, with enough padding to breathe. */
.session-list__row {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  padding: 0.5rem 0.55rem;
  border-radius: 6px;
  cursor: pointer;
  border: 1px solid transparent;
}
.session-list__row:hover {
  background: var(--th-raised);
}
.session-list__row--selected {
  background: var(--th-raised);
  border-color: var(--th-accent);
}
.session-list__row--checked {
  background: var(--th-raised);
  border-color: var(--th-accent);
}
/* Background activity: a green border on the card, distinct from the selected
   card's accent border and from the viewed session's breathing dot. */
.session-list__row--active {
  border-color: var(--th-green);
}
.session-list__row--drag-over {
  border-color: var(--th-accent);
  border-style: dashed;
}
.session-list__row[draggable='true'] {
  cursor: grab;
}
.session-list__row-main {
  display: flex;
  align-items: center;
  gap: 0.4rem;
}
.session-list__check {
  accent-color: var(--th-accent);
  flex: 0 0 auto;
}
.session-list__pin-mark {
  color: var(--th-warning);
  font-size: 0.75rem;
  flex: 0 0 auto;
}
.session-list__name {
  font-family: var(--app-code-font);
  font-size: 0.85rem;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* The row's secondary line. The single-line ellipsis matters: a long pane title
   must never wrap the row or push the action buttons. */
.session-list__subtitle {
  color: var(--th-text-lo);
  font-size: 0.72rem;
  padding-left: 0.05rem;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.session-list__actions {
  display: none;
  gap: 0.2rem;
  flex: 0 0 auto;
}
.session-list__row:hover .session-list__actions,
.session-list__row--selected .session-list__actions,
.session-list__row:focus-within .session-list__actions {
  display: inline-flex;
}
.session-list__icon-btn {
  background: none;
  border: none;
  color: var(--th-text-mid);
  cursor: pointer;
  font-size: 0.85rem;
  min-width: 24px;
  min-height: 24px;
  padding: 0 0.2rem;
}
.session-list__icon-btn:disabled {
  opacity: 0.35;
  cursor: default;
}
.session-list__icon-btn:hover {
  color: var(--th-text-hi);
}
.session-list__icon-btn--danger:hover {
  color: var(--th-danger);
}
.session-list__rename {
  display: flex;
  gap: 0.4rem;
  width: 100%;
}
.session-list__batch,
.session-list__confirm {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.8rem;
  color: var(--th-text-hi);
  border-top: 1px solid var(--th-border);
  padding-top: 0.5rem;
}
.session-list__batch-count {
  color: var(--th-text-mid);
  margin-right: auto;
}
</style>
