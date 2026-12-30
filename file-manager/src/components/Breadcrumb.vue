<script setup>
import { computed, ref } from 'vue'
import { CATEGORY_MAP } from '../utils/categories.js'
import { canDropOn, pathsFromEvent, drag } from '../utils/dragPaths.js'

const props = defineProps({ path: String, mode: String, query: String, category: String, count: Number })
const emit = defineEmits(['navigate', 'drop-move'])

// 把条目拖到上级路径的面包屑上 = 移动（Ctrl / ⌥ = 复制）
const dropPath = ref('')
function over(ev, c) {
  if (!canDropOn(c.path)) return
  ev.preventDefault()
  ev.dataTransfer.dropEffect = ev.ctrlKey || ev.altKey || ev.metaKey ? 'copy' : 'move'
  dropPath.value = c.path
}
function drop(ev, c) {
  if (!canDropOn(c.path)) return
  ev.preventDefault()
  ev.stopPropagation()
  dropPath.value = ''
  const paths = pathsFromEvent(ev)
  drag.paths = []
  if (paths.length) emit('drop-move', { paths, dest: c.path, copy: ev.ctrlKey || ev.altKey || ev.metaKey })
}

const crumbs = computed(() => {
  const segs = props.path.split('/').filter(Boolean)
  return [{ name: '根目录', path: '/' }, ...segs.map((s, i) => ({ name: s, path: '/' + segs.slice(0, i + 1).join('/') }))]
})
const searchTitle = computed(() => {
  const parts = []
  if (props.category !== 'all') parts.push(CATEGORY_MAP[props.category]?.label)
  if (props.query.trim()) parts.push(`“${props.query.trim()}”`)
  return parts.join(' · ')
})
</script>

<template>
  <div class="crumbs">
    <template v-if="mode === 'trash'">
      <span class="crumb current">回收站</span>
    </template>
    <template v-else-if="mode === 'browse'">
      <template v-for="(c, i) in crumbs" :key="c.path">
        <span v-if="i" class="sep">/</span>
        <button
          class="crumb"
          :class="{ current: i === crumbs.length - 1, 'drop-target': dropPath === c.path }"
          :disabled="i === crumbs.length - 1"
          @click="emit('navigate', c.path)"
          @dragover="over($event, c)"
          @dragleave="dropPath = ''"
          @drop="drop($event, c)"
        >{{ c.name }}</button>
      </template>
    </template>
    <template v-else>
      <button class="crumb" @click="emit('navigate', '/')">根目录</button>
      <span class="sep">/</span>
      <span class="crumb current">搜索：{{ searchTitle }}</span>
      <span class="crumb-count">{{ count }} 项结果</span>
    </template>
  </div>
</template>
