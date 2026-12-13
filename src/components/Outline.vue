<script setup>
import { computed, onMounted, onBeforeUnmount, ref } from 'vue'
import Sortable from 'sortablejs'

const props = defineProps({
  doc: { type: Object, required: true }, // result of parse()
  cursorLine: { type: Number, default: 0 }
})
const emit = defineEmits(['jump', 'move'])

const list = ref(null)
let sortable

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
    onEnd ({ item, from, oldIndex, newIndex }) {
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
  <nav class="outline">
    <button class="o-title" @click="emit('jump', 0)">
      {{ doc.title || 'Bez názvu' }}
    </button>

    <ol ref="list" class="o-pages">
      <li
        v-for="(p, i) in doc.pages"
        :key="p.line + ':' + p.label"
        :class="{ active: i === activePage }"
      >
        <div class="o-page">
          <span class="handle" aria-label="Přesunout stránku">≡</span>
          <button @click="emit('jump', p.line)">
            <strong>{{ p.label }}</strong>
            <span v-if="p.desc" class="desc">{{ p.desc }}</span>
          </button>
        </div>
        <ul v-if="p.panels.length" class="o-panels">
          <li v-for="pn in p.panels" :key="pn.line">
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
