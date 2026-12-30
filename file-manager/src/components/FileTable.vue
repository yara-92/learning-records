<script setup>
import { computed, ref, watch, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { iconOf } from '../utils/categories.js'
import { drag, DRAG_MIME, canDropOn, pathsFromEvent } from '../utils/dragPaths.js'
import { formatSize, formatDate } from '../utils/format.js'

const props = defineProps({
  entries: Array,
  selected: Array,
  sortKey: String,
  sortDir: String,
  loading: Boolean,
  error: String,
  mode: String,
  total: Number,
  hasMore: Boolean,
  loadingMore: Boolean
})
const emit = defineEmits(['open', 'select-one', 'toggle', 'toggle-all', 'sort', 'preview', 'download', 'rename', 'delete', 'goto', 'load-more', 'context', 'drop-move'])

// ---- 无限滚动：底部哨兵进入视口就加载下一页 ----
const wrap = ref(null)
const sentinel = ref(null)
let io = null
const visible = () => {
  const el = sentinel.value
  const root = wrap.value
  if (!el || !root) return false
  const a = el.getBoundingClientRect()
  const b = root.getBoundingClientRect()
  return a.top < b.bottom + 200
}
const maybeMore = () => visible() && props.hasMore && emit('load-more')
onMounted(() => {
  io = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && emit('load-more'), { root: wrap.value, rootMargin: '200px' })
})
onBeforeUnmount(() => io?.disconnect())
watch(sentinel, (el, old) => {
  if (old) io?.unobserve(old)
  if (el) io?.observe(el)
})
// 新一页渲染后，如果哨兵仍在视口内（内容不足一屏），继续加载
watch(() => props.entries.length, async () => (await nextTick(), maybeMore()))

const selectedSet = computed(() => new Set(props.selected))
const allChecked = computed(() => props.entries.length > 0 && props.selected.length === props.entries.length)
const arrow = (k) => (props.sortKey === k ? (props.sortDir === 'asc' ? '↑' : '↓') : '')

function onRow(e, entry) {
  if (e.ctrlKey || e.metaKey) emit('toggle', entry.path)
  else emit('select-one', entry.path)
}
// ---- 应用内拖拽：把行拖进文件夹 = 移动（按住 Ctrl / ⌥ = 复制）----
const dropPath = ref('')
function onDragStart(ev, e) {
  const paths = selectedSet.value.has(e.path) ? [...props.selected] : [e.path]
  drag.paths = paths
  ev.dataTransfer.effectAllowed = 'copyMove'
  ev.dataTransfer.setData(DRAG_MIME, JSON.stringify(paths))
}
function onDragEnd() {
  drag.paths = []
  dropPath.value = ''
}
function onDragOver(ev, e) {
  if (e.type !== 'folder' || !canDropOn(e.path)) return // 非文件夹 / 自己 / 子孙：不接受（光标显示禁止）
  ev.preventDefault()
  ev.dataTransfer.dropEffect = ev.ctrlKey || ev.altKey || ev.metaKey ? 'copy' : 'move'
  dropPath.value = e.path
}
function onDragLeave(ev, e) {
  if (dropPath.value === e.path && !ev.currentTarget.contains(ev.relatedTarget)) dropPath.value = ''
}
function onDrop(ev, e) {
  if (e.type !== 'folder' || !canDropOn(e.path)) return
  ev.preventDefault()
  ev.stopPropagation()
  dropPath.value = ''
  const paths = pathsFromEvent(ev)
  drag.paths = []
  if (paths.length) emit('drop-move', { paths, dest: e.path, copy: ev.ctrlKey || ev.altKey || ev.metaKey })
}

function onDbl(entry) {
  emit('open', entry)
}
</script>

<template>
 <div ref="wrap" class="table-wrap">
    <div v-if="error" class="state state-error" role="alert">
      <b>出错了</b>
      <span>{{ error }}</span>
    </div>
    <div v-else-if="loading && !entries.length" class="state">正在加载…</div>
    <div v-else-if="!entries.length" class="state">
      <template v-if="mode === 'search'"><b>没有找到匹配的文件</b><span>换个关键词，或切换分类再试。</span></template>
      <template v-else><b>这个文件夹是空的</b><span>把文件拖到这里，或点右上角“上传文件”。</span></template>
    </div>
    <table v-else class="ftable" :class="{ loading }">
      <thead>
        <tr>
          <th class="c-check"><input type="checkbox" :checked="allChecked" aria-label="全选" @change="emit('toggle-all')" /></th>
          <th class="c-name"><button @click="emit('sort', 'name')">名称 {{ arrow('name') }}</button></th>
          <th class="c-size"><button @click="emit('sort', 'size')">大小 {{ arrow('size') }}</button></th>
          <th class="c-date"><button @click="emit('sort', 'mtime')">修改时间 {{ arrow('mtime') }}</button></th>
          <th class="c-act"><span class="sr-only">操作</span></th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="e in entries"
          :key="e.path"
          :class="{ selected: selectedSet.has(e.path), 'drop-target': dropPath === e.path }"
          draggable="true"
          @click="onRow($event, e)"
          @dblclick="onDbl(e)"
          @contextmenu.prevent="emit('context', $event, e)"
          @dragstart="onDragStart($event, e)"
          @dragend="onDragEnd"
          @dragover="onDragOver($event, e)"
          @dragleave="onDragLeave($event, e)"
          @drop="onDrop($event, e)"
        >
          <td class="c-check" @click.stop><input type="checkbox" :checked="selectedSet.has(e.path)" :aria-label="`选择 ${e.name}`" @change="emit('toggle', e.path)" /></td>
          <td class="c-name">
            <button class="name-btn" @click.stop="emit('open', e)" :title="e.name">
              <span class="ficon" aria-hidden="true">{{ iconOf(e) }}</span>
              <span class="fname">{{ e.name }}</span>
            </button>
            <button v-if="mode === 'search'" class="where" @click.stop="emit('goto', e.parent)" :title="`打开所在位置 ${e.parent}`">{{ e.parent }}</button>
          </td>
          <td class="c-size">{{ e.type === 'folder' ? '—' : formatSize(e.size) }}</td>
          <td class="c-date">{{ formatDate(e.mtime) }}</td>
          <td class="c-act" @click.stop>
            <button v-if="e.preview" class="ibtn" title="预览" @click="emit('preview', e)">预览</button>
            <button class="ibtn" :title="e.type === 'folder' ? '打包为 zip 下载' : '下载'" @click="emit('download', e)">下载</button>
            <button class="ibtn" title="重命名" @click="emit('rename', e)">重命名</button>
            <button class="ibtn danger" title="删除" @click="emit('delete', e)">删除</button>
          </td>
        </tr>
      </tbody>
    </table>
    <div v-if="entries.length" class="listfoot">
      <span v-if="loadingMore">正在加载更多…</span>
      <span v-else>已显示 {{ entries.length }} / {{ total }} 项</span>
      <button v-if="hasMore && !loadingMore" class="ibtn" @click="emit('load-more')">加载更多</button>
    </div>
    <div v-if="hasMore" ref="sentinel" class="sentinel" aria-hidden="true"></div>
  </div>
</template>
