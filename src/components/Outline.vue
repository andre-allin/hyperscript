<script setup>
import { computed, onMounted, onBeforeUnmount, ref, watch, nextTick } from 'vue'
import Sortable from 'sortablejs'

const props = defineProps({
  doc: { type: Object, required: true }, // result of parse()
  cursorLine: { type: Number, default: 0 },
  visible: { type: Object, default: null } // { top, bottom } lines on screen in the editor
})
const emit = defineEmits(['jump', 'move'])

const list = ref(null)
const nav = ref(null)
const box = ref(null) // { top, height } px of the "what's on screen" box
const dragging = ref(false)
let sortable

// Map a (fractional) script line to a y position in the outline: every page row and
// panel row is an anchor at its heading line; in between we interpolate, and after the
// last row we run on to the end of the list.
function measure () {
  if (!props.visible || !list.value || !nav.value) { box.value = null; return }
  const base = nav.value.getBoundingClientRect().top
  const anchors = []
  for (const el of list.value.querySelectorAll('[data-line]')) {
    anchors.push({ line: +el.dataset.line, y: el.getBoundingClientRect().top - base })
  }
  if (!anchors.length) { box.value = null; return }
  anchors.push({ line: props.doc.lines.length, y: list.value.getBoundingClientRect().bottom - base })
  const yAt = (l) => {
    if (l <= anchors[0].line) return anchors[0].y
    for (let k = 1; k < anchors.length; k++) {
      const a = anchors[k - 1]
      const b = anchors[k]
      if (l <= b.line) return a.y + (b.y - a.y) * ((l - a.line) / ((b.line - a.line) || 1))
    }
    return anchors[anchors.length - 1].y
  }
  const top = yAt(props.visible.top)
  const height = Math.max(22, yAt(props.visible.bottom) - top)
  box.value = { top, height }
}

// Keep the box in view when the editor scrolls far.
function follow () {
  const side = nav.value?.parentElement
  if (!box.value || !side) return
  const { top, height } = box.value
  const navTop = nav.value.offsetTop
  const bar = parseFloat(getComputedStyle(side).paddingTop) // room for the top bar lying over the outline
  if (navTop + top - bar < side.scrollTop) side.scrollTo({ top: navTop + top - bar - 12, behavior: 'smooth' })
  else if (navTop + top + Math.min(height, side.clientHeight - bar - 24) > side.scrollTop + side.clientHeight) {
    side.scrollTo({ top: navTop + top + Math.min(height, side.clientHeight - bar - 24) - side.clientHeight + 12, behavior: 'smooth' })
  }
}

watch(() => props.visible, () => { measure(); follow() })
watch(() => props.doc, () => nextTick(measure))
let ro
onMounted(() => {
  ro = new ResizeObserver(() => measure())
  ro.observe(nav.value)
})
onBeforeUnmount(() => ro?.disconnect())

// Index of the page containing the cursor
const activePage = computed(() => {
  let idx = -1
  props.doc.pages.forEach((p, i) => { if (p.line <= props.cursorLine) idx = i })
  return idx
})

onMounted(() => {
  sortable = Sortable.create(list.value, {
    handle: '.handle',
    animation: 150,
    forceFallback: true, // same pointer-based dragging on desktop and iOS
    onStart () { dragging.value = true },
    onEnd ({ item, from, oldIndex, newIndex }) {
      dragging.value = false
      nextTick(measure)
      if (oldIndex === newIndex) return
      // Put the DOM back where Vue left it; Vue re-renders from the new text.
      from.removeChild(item)
      from.insertBefore(item, from.children[oldIndex] ?? null)
      emit('move', oldIndex, newIndex)
    }
  })
})
onBeforeUnmount(() => sortable?.destroy())
</script>

<template>
  <nav ref="nav" class="outline">
    <div
      v-if="box && !dragging"
      class="o-view"
      :style="{ transform: `translateY(${box.top}px)`, height: box.height + 'px' }"
    />
    <button class="o-title" @click="emit('jump', 0)">
      {{ doc.title || 'Bez názvu' }}
    </button>

    <ol ref="list" class="o-pages">
      <li
        v-for="(p, i) in doc.pages"
        :key="p.line + ':' + p.label"
        :class="{ active: i === activePage }"
      >
        <div class="o-page" :data-line="p.line">
          <span class="handle" aria-label="Přesunout stránku">≡</span>
          <button :class="{ 'has-desc': p.desc }" @click="emit('jump', p.line)">
            <strong>{{ p.label }}</strong>
            <span v-if="p.desc" class="desc">{{ p.desc }}</span>
          </button>
        </div>
        <ul v-if="p.panels.length" class="o-panels">
          <li v-for="pn in p.panels" :key="pn.line" :data-line="pn.line">
            <button @click="emit('jump', pn.line)">
              <span class="pn">{{ pn.label.replace(/^Panels? /, '') }}</span>
              <span class="desc">{{ pn.desc }}</span>
            </button>
          </li>
        </ul>
      </li>
    </ol>

    <p v-if="!doc.pages.length" class="o-empty">
      Napiš <code>PAGE</code> na samostatný řádek a vznikne první stránka.
    </p>
  </nav>
</template>
