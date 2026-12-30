<script setup>
import { computed } from 'vue'
import { CATEGORY_LIST } from '../utils/categories.js'
import { formatSize } from '../utils/format.js'

const props = defineProps({ category: String, usage: Object, mode: String })
const emit = defineEmits(['select', 'trash', 'reindex'])

const TRASH_COLOR = '#8a94a0'

const segments = computed(() => {
  const u = props.usage
  if (!u || !u.quota) return []
  const parts = CATEGORY_LIST.map((c) => ({ key: c.key, label: c.label, color: c.color, size: u.byCategory?.[c.key]?.size || 0 }))
  parts.push({ key: 'trash', label: '回收站', color: TRASH_COLOR, size: u.trashSize || 0, hatch: true })
  return parts.filter((c) => c.size > 0).map((c) => ({ ...c, pct: Math.max(0.6, (c.size / u.quota) * 100) }))
})
const percent = computed(() => (props.usage?.quota ? Math.min(100, (props.usage.used / props.usage.quota) * 100) : 0))
const count = (key) => props.usage?.byCategory?.[key]?.count ?? 0
const inTrash = computed(() => props.mode === 'trash')
</script>

<template>
  <aside class="sidebar">
    <nav class="cat-nav" aria-label="文件分类">
      <button class="cat" :class="{ active: !inTrash && category === 'all' }" @click="emit('select', 'all')">
        <span class="cat-icon">🗂️</span><span class="cat-name">全部文件</span>
        <span class="cat-count">{{ usage ? usage.fileCount : '' }}</span>
      </button>
      <button v-for="c in CATEGORY_LIST" :key="c.key" class="cat" :class="{ active: !inTrash && category === c.key }" @click="emit('select', c.key)">
        <span class="cat-dot" :style="{ background: c.color }"></span><span class="cat-name">{{ c.label }}</span>
        <span class="cat-count">{{ usage ? count(c.key) : '' }}</span>
      </button>
      <button class="cat cat-trash" :class="{ active: inTrash }" @click="emit('trash')">
        <span class="cat-icon">🗑️</span><span class="cat-name">回收站</span>
        <span class="cat-count">{{ usage?.trashCount || '' }}</span>
      </button>
    </nav>

    <section class="storage" aria-label="存储空间">
      <div class="storage-head">
        <span>存储空间</span>
        <strong v-if="usage">{{ percent.toFixed(percent < 10 ? 1 : 0) }}%</strong>
      </div>
      <div class="storage-bar" role="img" :aria-label="usage ? `已用 ${formatSize(usage.used)}，共 ${formatSize(usage.quota)}` : '加载中'">
        <span v-for="s in segments" :key="s.key" :class="{ hatch: s.hatch }" :style="{ width: s.pct + '%', '--seg': s.color }" :title="`${s.label} ${formatSize(s.size)}`"></span>
      </div>
      <div v-if="usage" class="storage-text">
        已用 <b>{{ formatSize(usage.used) }}</b> / {{ formatSize(usage.quota) }}
      </div>
      <ul v-if="usage" class="storage-legend">
        <li v-for="s in segments" :key="s.key"><i :class="{ hatch: s.hatch }" :style="{ '--seg': s.color }"></i>{{ s.label }}<span>{{ formatSize(s.size) }}</span></li>
      </ul>
      <div v-if="usage" class="storage-foot">
        <span>{{ usage.fileCount }} 个文件 · {{ usage.folderCount }} 个文件夹</span>
        <button class="ibtn" title="以存储为准重新扫描并重建索引（外部直接改动了存储目录时使用）" @click="emit('reindex')">重建索引</button>
      </div>
    </section>
  </aside>
</template>
