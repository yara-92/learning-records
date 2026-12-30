<script setup>
import { ref, onMounted, onBeforeUnmount, nextTick } from 'vue'

const props = defineProps({ x: Number, y: Number, items: Array })
const emit = defineEmits(['select', 'close'])
const el = ref(null)
const pos = ref({ left: props.x, top: props.y })

const buttons = () => [...(el.value?.querySelectorAll('button:not(:disabled)') || [])]
function onOutside(e) {
  if (!el.value?.contains(e.target)) emit('close')
}
function onKey(e) {
  if (e.key === 'Escape') return emit('close')
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
  e.preventDefault()
  const b = buttons()
  const i = b.indexOf(document.activeElement)
  b[(i + (e.key === 'ArrowDown' ? 1 : -1) + b.length) % b.length]?.focus()
}
const close = () => emit('close')

onMounted(async () => {
  await nextTick()
  const r = el.value.getBoundingClientRect() // 保证菜单完整显示在视口内
  pos.value = {
    left: Math.max(4, Math.min(props.x, window.innerWidth - r.width - 4)),
    top: Math.max(4, Math.min(props.y, window.innerHeight - r.height - 4))
  }
  buttons()[0]?.focus()
  window.addEventListener('mousedown', onOutside, true)
  window.addEventListener('keydown', onKey)
  window.addEventListener('resize', close)
  window.addEventListener('blur', close)
  window.addEventListener('scroll', close, true)
})
onBeforeUnmount(() => {
  window.removeEventListener('mousedown', onOutside, true)
  window.removeEventListener('keydown', onKey)
  window.removeEventListener('resize', close)
  window.removeEventListener('blur', close)
  window.removeEventListener('scroll', close, true)
})
</script>

<template>
  <ul ref="el" class="ctxmenu" role="menu" :style="{ left: pos.left + 'px', top: pos.top + 'px' }" @contextmenu.prevent>
    <template v-for="(it, i) in items" :key="i">
      <li v-if="it.divider" class="ctx-div" role="separator"></li>
      <li v-else role="none">
        <button type="button" role="menuitem" class="ctx-item" :class="{ danger: it.danger }" :disabled="it.disabled" @click="emit('select', it.id)">{{ it.label }}</button>
      </li>
    </template>
  </ul>
</template>
