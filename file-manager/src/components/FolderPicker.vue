<script setup>
import { ref, computed, watch, onBeforeUnmount } from 'vue'
import provider from '../storage'
import { picker, settlePicker } from '../composables/usePicker.js'
import { prompt } from '../composables/useDialog.js'
import { checkName } from '../utils/format.js'

const path = ref('/')
const folders = ref([])
const total = ref(0)
const hasMore = ref(false)
const loading = ref(false)
const error = ref('')
let seq = 0

async function load(p, { append = false } = {}) {
  const my = ++seq
  loading.value = true
  error.value = ''
  try {
    const r = await provider.list(p, { foldersOnly: true, offset: append ? folders.value.length : 0, limit: 200 })
    if (my !== seq) return
    folders.value = append ? [...folders.value, ...r.entries] : r.entries
    total.value = r.total
    hasMore.value = r.hasMore
  } catch (e) {
    if (my !== seq) return
    if (e.code === 'NOT_FOUND' && p !== '/') {
      path.value = '/' // 起始文件夹已经不存在了
      return load('/')
    }
    error.value = e.message
    folders.value = []
  } finally {
    if (my === seq) loading.value = false
  }
}

const insideExcluded = (p) => picker.exclude.some((x) => p === x || p.startsWith(x + '/'))
const crumbs = computed(() => {
  const segs = path.value.split('/').filter(Boolean)
  return [{ name: '根目录', path: '/' }, ...segs.map((s, i) => ({ name: s, path: '/' + segs.slice(0, i + 1).join('/') }))]
})
const hint = computed(() => {
  if (insideExcluded(path.value)) return '不能选择被操作的文件夹本身或它的子文件夹'
  if (picker.blockSame === path.value) return '所选项目已经在这个文件夹里了'
  return ''
})
const canConfirm = computed(() => !hint.value && !error.value)

function enter(p) {
  path.value = p
  load(p)
}
async function newFolder() {
  const name = await prompt({ title: '在这里新建文件夹', placeholder: '文件夹名称', confirmText: '创建', validate: checkName })
  if (name == null) return
  try {
    await provider.createFolder(path.value, name)
    await load(path.value)
  } catch (e) {
    error.value = e.message
  }
}
const confirm = () => canConfirm.value && settlePicker(path.value)
const cancel = () => settlePicker(null)

function onKey(e) {
  if (e.key === 'Escape') cancel()
}
watch(
  () => picker.open,
  (open) => {
    if (open) {
      path.value = picker.startPath || '/'
      load(path.value)
      window.addEventListener('keydown', onKey)
    } else window.removeEventListener('keydown', onKey)
  }
)
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <div v-if="picker.open" class="modal-back" @click.self="cancel">
    <div class="dialog picker" role="dialog" aria-modal="true" :aria-label="picker.title">
      <h2>{{ picker.title }}</h2>
      <div class="crumbs picker-crumbs">
        <template v-for="(c, i) in crumbs" :key="c.path">
          <span v-if="i" class="sep">/</span>
          <button type="button" class="crumb" :class="{ current: i === crumbs.length - 1 }" :disabled="i === crumbs.length - 1" @click="enter(c.path)">{{ c.name }}</button>
        </template>
      </div>
      <ul class="picker-list" aria-label="子文件夹">
        <li v-if="error" class="picker-empty err" role="alert">{{ error }}</li>
        <li v-else-if="loading && !folders.length" class="picker-empty">正在加载…</li>
        <li v-else-if="!folders.length" class="picker-empty">这个文件夹里没有子文件夹</li>
        <li v-for="f in folders" :key="f.path">
          <button type="button" class="picker-item" :disabled="insideExcluded(f.path)" :title="insideExcluded(f.path) ? '不能选择被操作的文件夹本身或它的子文件夹' : f.name" @click="enter(f.path)">
            <span class="ficon" aria-hidden="true">📁</span><span class="fname">{{ f.name }}</span><span class="chev-r" aria-hidden="true">›</span>
          </button>
        </li>
        <li v-if="hasMore" class="picker-more"><button type="button" class="ibtn" @click="load(path, { append: true })">加载更多（{{ folders.length }} / {{ total }}）</button></li>
      </ul>
      <p class="field-err picker-hint" role="status">{{ hint }}</p>
      <div class="dialog-actions picker-actions">
        <button type="button" class="btn sm" @click="newFolder">新建文件夹</button>
        <span class="spacer"></span>
        <button type="button" class="btn" @click="cancel">取消</button>
        <button type="button" class="btn primary" :disabled="!canConfirm" @click="confirm">{{ picker.confirmText }}</button>
      </div>
    </div>
  </div>
</template>
