<script setup>
import { ref, watch, computed, onMounted, onBeforeUnmount } from 'vue'
import { formatSize, formatDate } from '../utils/format.js'

const props = defineProps({ entry: Object, provider: Object, hasPrev: Boolean, hasNext: Boolean })
const emit = defineEmits(['close', 'prev', 'next', 'download'])

const text = ref('')
const truncated = ref(false)
const loading = ref(false)
const error = ref('')

const src = computed(() => (props.entry ? props.provider.previewUrl(props.entry.path, Math.round(props.entry.mtime)) : ''))

watch(
  () => props.entry?.path,
  async (p) => {
    text.value = ''
    error.value = ''
    truncated.value = false
    if (!p || props.entry.preview !== 'text') return
    loading.value = true
    try {
      const r = await props.provider.readText(p, 512 * 1024)
      if (props.entry?.path !== p) return
      text.value = r.text
      truncated.value = r.truncated
    } catch (e) {
      error.value = e.message
    } finally {
      loading.value = false
    }
  },
  { immediate: true }
)

function onKey(e) {
  if (e.key === 'Escape') emit('close')
  else if (e.key === 'ArrowLeft' && props.hasPrev) emit('prev')
  else if (e.key === 'ArrowRight' && props.hasNext) emit('next')
}
onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <div class="modal-back" @click.self="emit('close')">
    <div class="preview" role="dialog" aria-modal="true" :aria-label="`预览 ${entry.name}`">
      <header class="preview-head">
        <div class="preview-title">
          <b :title="entry.name">{{ entry.name }}</b>
          <span>{{ formatSize(entry.size) }} · {{ formatDate(entry.mtime) }}</span>
        </div>
        <div class="preview-actions">
          <button class="btn sm" :disabled="!hasPrev" @click="emit('prev')" title="上一个 (←)">上一个</button>
          <button class="btn sm" :disabled="!hasNext" @click="emit('next')" title="下一个 (→)">下一个</button>
          <button class="btn sm" @click="emit('download', entry)">下载</button>
          <button class="btn sm" @click="emit('close')" title="关闭 (Esc)">关闭</button>
        </div>
      </header>
      <div class="preview-body" :class="entry.preview">
        <img v-if="entry.preview === 'image'" :key="src" :src="src" :alt="entry.name" />
        <video v-else-if="entry.preview === 'video'" :key="src" :src="src" controls autoplay></video>
        <div v-else-if="entry.preview === 'audio'" class="audio-wrap"><span class="audio-ico">🎵</span><audio :key="src" :src="src" controls autoplay></audio></div>
        <iframe v-else-if="entry.preview === 'pdf'" :key="src" :src="src" title="PDF 预览"></iframe>
        <template v-else-if="entry.preview === 'text'">
          <p v-if="loading" class="muted">正在读取…</p>
          <p v-else-if="error" class="muted">{{ error }}</p>
          <pre v-else>{{ text }}</pre>
          <p v-if="truncated" class="trunc">文件较大，仅显示前 512 KB。</p>
        </template>
      </div>
    </div>
  </div>
</template>
