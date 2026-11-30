<script setup lang="ts">
// CodeMirror 6 binding. The editor owns its document; the parent owns the value.
//
// One instance per open file, which the parent arranges by keeping every open
// file's editor mounted and showing only the active one. Sharing one instance
// across tabs makes undo walk back through the tab switches themselves -- the
// document swap is an ordinary history entry -- so a reflex Ctrl-Z after
// switching tabs would pull the previous file's text into this one, and the next
// Save would write it there. Rebuilding the instance on each switch avoids that
// too, and loses something worse: the undo stack of every file the user switched
// away from.
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { EditorView, basicSetup } from 'codemirror'
import { Compartment, EditorState, type Text } from '@codemirror/state'
import { getLocale, onLocaleChange } from '../../i18n/index'
import { cmPhrases } from '../../i18n/editorPhrases'

const props = defineProps<{ modelValue: string; savedValue?: string; active?: boolean }>()
const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void
  (e: 'dirty-change', dirty: boolean): void
}>()

const host = ref<HTMLElement | null>(null)
let view: EditorView | null = null
const phraseCompartment = new Compartment()
let unregisterLocale: (() => void) | null = null
let savedText = props.savedValue ?? props.modelValue
let savedDoc: Text | null = null
let suppressDirtyEmit = false

function computeDirty(doc: Text): boolean {
  if (doc.length !== savedText.length) return true
  if (savedDoc && typeof doc.eq === 'function') {
    return !doc.eq(savedDoc)
  }
  const same = doc.toString() === savedText
  if (same) {
    savedDoc = doc
  }
  return !same
}

onMounted(() => {
  if (!host.value) return
  const currentLoc = getLocale()
  view = new EditorView({
    doc: props.modelValue,
    parent: host.value,
    extensions: [
      basicSetup,
      phraseCompartment.of(EditorState.phrases.of(cmPhrases[currentLoc] ?? {})),
      EditorView.updateListener.of((update) => {
        if (!update.docChanged || suppressDirtyEmit) return
        if (props.savedValue !== undefined) {
          emit('dirty-change', computeDirty(update.state.doc))
        } else {
          emit('update:modelValue', update.state.doc.toString())
        }
      }),
    ],
  })

  savedText = props.savedValue ?? props.modelValue
  savedDoc = props.modelValue === savedText ? view.state.doc : null

  unregisterLocale = onLocaleChange((locale) => {
    if (view) {
      view.dispatch({
        effects: phraseCompartment.reconfigure(EditorState.phrases.of(cmPhrases[locale] ?? {})),
      })
    }
  })
})

watch(
  () => props.savedValue,
  (nextSaved) => {
    if (nextSaved === undefined) return
    savedText = nextSaved
    if (!view) return
    const doc = view.state.doc
    if (doc.length === savedText.length && doc.toString() === savedText) {
      savedDoc = doc
      emit('dirty-change', false)
    } else {
      savedDoc = null
      emit('dirty-change', true)
    }
  },
)

watch(
  () => props.modelValue,
  (value) => {
    if (!view) return
    const doc = view.state.doc
    // Fast length check before flattening; only replace when externally updated.
    if (doc.length === value.length && doc.toString() === value) return
    suppressDirtyEmit = true
    try {
      view.dispatch({ changes: { from: 0, to: doc.length, insert: value } })
      if (props.savedValue !== undefined) {
        savedDoc = value === savedText ? view.state.doc : null
      }
    } finally {
      suppressDirtyEmit = false
    }
    if (props.savedValue !== undefined) {
      emit('dirty-change', computeDirty(view.state.doc))
    }
  },
)

function getContent(): string {
  return view ? view.state.doc.toString() : props.modelValue
}

function setContent(value: string, saved?: string): void {
  if (saved !== undefined) {
    savedText = saved
  }
  if (!view) return
  const doc = view.state.doc
  suppressDirtyEmit = true
  try {
    if (doc.length !== value.length || doc.toString() !== value) {
      view.dispatch({ changes: { from: 0, to: doc.length, insert: value } })
    }
    savedDoc = value === savedText ? view.state.doc : null
  } finally {
    suppressDirtyEmit = false
  }
  if (props.savedValue !== undefined) {
    emit('dirty-change', computeDirty(view.state.doc))
  }
}

defineExpose({
  getContent,
  setContent,
})

// An instance that is not on screen has no dimensions, so it cannot measure
// itself -- and CodeMirror's own sizing follows the element it is given. Showing
// one again is what asks it to measure, so that is where the request goes. The
// editor measures itself once when it is created, which covers the case of a
// file that is opened while it is the one being shown.
watch(
  () => props.active,
  (isActive) => {
    if (isActive) view?.requestMeasure()
  },
)

onBeforeUnmount(() => {
  unregisterLocale?.()
  view?.destroy()
  view = null
})
</script>

<template>
  <div ref="host" class="code-editor"></div>
</template>

<style scoped>
.code-editor {
  height: 100%;
  overflow: auto;
}

.code-editor :deep(.cm-editor) {
  height: 100%;
  font-size: 13px;
}

.code-editor :deep(.cm-scroller) {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', monospace;
}
</style>
