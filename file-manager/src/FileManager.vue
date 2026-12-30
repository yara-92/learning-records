<script setup>
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import provider from './storage'
import { auth, logout } from './auth/useAuth.js'
import { useFileManager } from './composables/useFileManager.js'
import { useUploadQueue } from './composables/useUploadQueue.js'
import { toast } from './composables/useToast.js'
import { dialog } from './composables/useDialog.js'
import { readDataTransfer, collect, collectFromFileList, MAX_FILES } from './utils/dropEntries.js'
import { formatSize } from './utils/format.js'
import Sidebar from './components/Sidebar.vue'
import Breadcrumb from './components/Breadcrumb.vue'
import FileTable from './components/FileTable.vue'
import TrashTable from './components/TrashTable.vue'
import UploadPanel from './components/UploadPanel.vue'
import PreviewModal from './components/PreviewModal.vue'
import PasswordDialog from './components/PasswordDialog.vue'
import ContextMenu from './components/ContextMenu.vue'
import { picker } from './composables/usePicker.js'

const fm = useFileManager(provider)
const uq = useUploadQueue(provider, {
  config: fm.config,
  onTaskDone: () => fm.scheduleRefresh()
})

const fileInput = ref(null)
const dirInput = ref(null)
const scanning = ref(false) // 正在读取文件夹目录树
const searchText = ref('')
const previewing = ref(null)
const pwOpen = ref(false)
const menu = ref(null) // 右键菜单：{ x, y }
const dragging = ref(false)
let dragDepth = 0

// ---- 预览：在已加载的可预览文件之间切换 ----
const previewables = computed(() => fm.state.entries.filter((e) => e.preview))
const previewIndex = computed(() => previewables.value.findIndex((e) => e.path === previewing.value?.path))
const openPreview = (e) => (previewing.value = e)
function stepPreview(d) {
  const next = previewables.value[previewIndex.value + d]
  if (next) previewing.value = next
}

function openEntry(e) {
  if (e.type === 'folder') fm.navigate(e.path)
  else if (e.preview) openPreview(e)
  else fm.download(e)
}

// ---- 上传入口（上传到最近浏览的目录）：文件 / 整个文件夹，拖拽或点击选择 ----
const pickFiles = () => fileInput.value?.click()
const pickDir = () => dirInput.value?.click()

/** 统一的入库流程：读取 → 提示 → 配额预检 → 建目录树 → 入队 */
async function ingest(readFiles) {
  scanning.value = true
  let found
  try {
    found = await readFiles()
  } catch (e) {
    toast.error(`读取失败：${e.message}`)
    return
  } finally {
    scanning.value = false
  }
  const { files, emptyDirs, hidden, unreadable, truncated } = found
  if (truncated) toast.error(`文件数量超过 ${MAX_FILES} 个，仅处理前 ${MAX_FILES} 个，请分批上传`)
  if (unreadable) toast.error(`${unreadable} 个文件或文件夹无法读取，已跳过`)
  if (hidden) toast.info(`已忽略 ${hidden} 个隐藏文件/文件夹（名称以“.”开头）`)
  if (!files.length && !emptyDirs.length) return

  // 配额预检：整体超过剩余空间就直接拒绝，而不是传到一半才失败
  const total = files.reduce((s, f) => s + f.file.size, 0)
  const free = fm.usage.value?.free
  if (free != null && total > free) {
    toast.error(`所选内容共 ${formatSize(total)}，超过剩余空间 ${formatSize(free)}（回收站也占用空间，可清空后重试）`)
    return
  }

  const dir = fm.state.path
  const { added } = await uq.add(files, dir, { emptyDirs })
  const hasFolders = emptyDirs.length > 0 || files.some((f) => f.path.includes('/'))
  if (hasFolders) {
    toast.info(`已创建目录结构，${added} 个文件开始上传到 ${dir}`)
    fm.scheduleRefresh() // 目录已创建好，先刷新出来
  }
}

function onPick(e) {
  const list = [...e.target.files]
  e.target.value = ''
  ingest(async () => collectFromFileList(list))
}
function onPickDir(e) {
  const list = [...e.target.files]
  e.target.value = ''
  ingest(async () => collectFromFileList(list))
}

const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files')
function onDragEnter(e) {
  if (!hasFiles(e)) return
  dragDepth++
  dragging.value = true
}
function onDragLeave(e) {
  if (!hasFiles(e)) return
  dragDepth = Math.max(0, dragDepth - 1)
  if (!dragDepth) dragging.value = false
}
function onDrop(e) {
  dragDepth = 0
  dragging.value = false
  if (!hasFiles(e)) return
  // ⚠️ DataTransferItem 只在 drop 事件的同步阶段有效：先同步取出 entry，再异步遍历
  const sources = readDataTransfer(e.dataTransfer)
  ingest(() => collect(sources))
}
const onDragOver = (e) => hasFiles(e) && e.preventDefault()

// ---- 右键菜单 / 移动复制 / 打包下载 ----
function onContext(ev, entry) {
  if (!fm.selected.value.includes(entry.path)) fm.selectOnly(entry.path) // 右键点到未选中的行：先只选它
  menu.value = { x: ev.clientX, y: ev.clientY }
}
const menuItems = computed(() => {
  const sel = fm.selectedEntries.value
  if (!sel.length) return []
  const one = sel.length === 1 ? sel[0] : null
  const items = []
  if (one) {
    if (one.type === 'folder') items.push({ id: 'open', label: '打开' })
    else if (one.preview) items.push({ id: 'preview', label: '预览' })
    if (fm.mode.value === 'search') items.push({ id: 'goto', label: '打开所在位置' })
    items.push({ id: 'download', label: one.type === 'folder' ? '下载（打包为 zip）' : '下载' })
    items.push({ id: 'rename', label: '重命名' })
  } else items.push({ id: 'download', label: `打包下载 ${sel.length} 项（zip）` })
  items.push({ divider: true }, { id: 'move', label: '移动到…' }, { id: 'copy', label: '复制到…' }, { divider: true }, { id: 'delete', label: '删除', danger: true })
  return items
})
function onMenuSelect(id) {
  menu.value = null
  const sel = fm.selectedEntries.value
  const one = sel.length === 1 ? sel[0] : null
  if (id === 'open' && one) fm.navigate(one.path)
  else if (id === 'preview' && one) openPreview(one)
  else if (id === 'goto' && one) fm.navigate(one.parent)
  else if (id === 'download') fm.downloadEntries(sel)
  else if (id === 'rename' && one) fm.renameEntry(one)
  else if (id === 'move') fm.transfer('move', sel)
  else if (id === 'copy') fm.transfer('copy', sel)
  else if (id === 'delete') fm.deleteEntries(sel)
}
/** 把条目拖进某个文件夹 / 面包屑：移动；按住 Ctrl 或 ⌥ 为复制 */
function onDropMove({ paths, dest, copy }) {
  fm.transfer(copy ? 'copy' : 'move', paths.map(fm.entryByPath), dest)
}

// ---- 键盘 ----
function onKey(e) {
  if (dialog.open || picker.open || previewing.value || pwOpen.value || menu.value) return
  const tag = document.activeElement?.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA') return
  if (e.key === 'Delete' && fm.selectedEntries.value.length) fm.deleteEntries(fm.selectedEntries.value)
  else if (e.key === 'F2' && fm.selectedEntries.value.length === 1) fm.renameEntry(fm.selectedEntries.value[0])
  else if (e.key === 'Escape') fm.clearSelection()
}
function onBeforeUnload(e) {
  if (uq.active.value) {
    e.preventDefault()
    e.returnValue = ''
  }
}

function clearSearch() {
  searchText.value = ''
  fm.setQuery('')
}
function onCategory(key) {
  searchText.value = ''
  fm.setCategory(key)
}
function openTrash() {
  searchText.value = ''
  fm.showTrash()
}

onMounted(() => {
  fm.init()
  window.addEventListener('keydown', onKey)
  window.addEventListener('beforeunload', onBeforeUnload)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
  window.removeEventListener('beforeunload', onBeforeUnload)
})
</script>

<template>
  <div class="app" @dragenter="onDragEnter" @dragleave="onDragLeave" @dragover="onDragOver" @drop.prevent="onDrop">
    <header class="topbar">
      <div class="brand"><span class="logo" aria-hidden="true"></span><span>文件管理器</span></div>
      <label class="search">
        <input v-model="searchText" type="search" placeholder="搜索全部文件名…" aria-label="搜索文件" @input="fm.setQuery(searchText)" />
        <button v-if="searchText" type="button" class="search-clear" aria-label="清除搜索" @click="clearSearch">✕</button>
      </label>
      <div class="top-actions">
        <button class="btn" :disabled="fm.mode.value !== 'browse'" :title="fm.mode.value !== 'browse' ? '请先回到目录视图' : ''" @click="fm.createFolder()">新建文件夹</button>
        <button class="btn" @click="pickDir" title="选择一个文件夹，连同其中的子文件夹一起上传">上传文件夹</button>
        <button class="btn primary" @click="pickFiles">上传文件</button>
        <input ref="fileInput" type="file" multiple hidden @change="onPick" />
        <input ref="dirInput" type="file" webkitdirectory multiple hidden @change="onPickDir" />
        <span class="userbox">
          <span class="who" :title="auth.user.username">👤 {{ auth.user.username }}</span>
          <button class="ibtn" @click="pwOpen = true">修改密码</button>
          <button class="ibtn" @click="logout()">退出</button>
        </span>
      </div>
    </header>

    <div class="body">
      <Sidebar :category="fm.state.category" :usage="fm.usage.value" :mode="fm.mode.value" @select="onCategory" @trash="openTrash" @reindex="fm.reindex()" />

      <main class="content">
        <div v-if="scanning || fm.state.working" class="scanbar" role="status"><span class="spinner" aria-hidden="true"></span>{{ fm.state.working || '正在读取文件夹…' }}</div>
        <div class="content-head">
          <Breadcrumb
            :path="fm.state.path"
            :mode="fm.mode.value"
            :query="fm.state.query"
            :category="fm.state.category"
            :count="fm.state.total"
            @navigate="fm.navigate"
            @drop-move="onDropMove"
          />
          <div v-if="fm.selected.value.length && fm.mode.value !== 'trash'" class="selbar">
            <span>已选 {{ fm.selected.value.length }} 项</span>
            <button class="ibtn" :title="fm.selectedEntries.value.length === 1 && fm.selectedEntries.value[0].type === 'file' ? '下载' : '流式打包为 zip 下载，保留目录结构'" @click="fm.downloadEntries(fm.selectedEntries.value)">
              {{ fm.selectedEntries.value.length === 1 && fm.selectedEntries.value[0].type === 'file' ? '下载' : '打包下载' }}
            </button>
            <button v-if="fm.selectedEntries.value.length === 1" class="ibtn" @click="fm.renameEntry(fm.selectedEntries.value[0])">重命名</button>
            <button class="ibtn" @click="fm.transfer('move', fm.selectedEntries.value)">移动到…</button>
            <button class="ibtn" @click="fm.transfer('copy', fm.selectedEntries.value)">复制到…</button>
            <button class="ibtn danger" @click="fm.deleteEntries(fm.selectedEntries.value)">删除</button>
            <button class="ibtn" @click="fm.clearSelection()">取消选择</button>
          </div>
        </div>

        <TrashTable
          v-if="fm.mode.value === 'trash'"
          :items="fm.trash.items"
          :total="fm.trash.total"
          :loading="fm.trash.loading"
          :error="fm.state.error"
          :retention-days="fm.retentionDays.value"
          @restore="(t) => fm.restoreTrashItems([t])"
          @purge="(t) => fm.purgeTrashItems([t])"
          @empty="fm.emptyTrash()"
        />
        <FileTable
          v-else
          :entries="fm.state.entries"
          :selected="fm.selected.value"
          :sort-key="fm.state.sortKey"
          :sort-dir="fm.state.sortDir"
          :loading="fm.state.loading"
          :error="fm.state.error"
          :mode="fm.mode.value"
          :total="fm.state.total"
          :has-more="fm.state.hasMore"
          :loading-more="fm.state.loadingMore"
          @open="openEntry"
          @select-one="fm.selectOnly"
          @toggle="fm.toggleSelect"
          @toggle-all="fm.toggleAll"
          @sort="fm.setSort"
          @preview="openPreview"
          @download="(e) => fm.downloadEntries([e])"
          @rename="fm.renameEntry"
          @delete="(e) => fm.deleteEntries([e])"
          @goto="fm.navigate"
          @load-more="fm.loadMore()"
          @context="onContext"
          @drop-move="onDropMove"
        />
      </main>
    </div>

    <UploadPanel
      :tasks="uq.tasks.value"
      :stats="uq.stats.value"
      @pause="uq.pause"
      @resume="uq.resume"
      @cancel="uq.cancel"
      @remove="uq.remove"
      @clear="uq.clearFinished"
      @pause-all="uq.pauseAll"
      @resume-all="uq.resumeAll"
      @retry-failed="uq.retryFailed"
      @cancel-all="uq.cancelAll"
    />

    <PreviewModal
      v-if="previewing"
      :entry="previewing"
      :provider="provider"
      :has-prev="previewIndex > 0"
      :has-next="previewIndex >= 0 && previewIndex < previewables.length - 1"
      @close="previewing = null"
      @prev="stepPreview(-1)"
      @next="stepPreview(1)"
      @download="fm.download"
    />
    <PasswordDialog v-if="pwOpen" @close="pwOpen = false" />
    <ContextMenu v-if="menu && menuItems.length" :x="menu.x" :y="menu.y" :items="menuItems" @select="onMenuSelect" @close="menu = null" />

    <div v-if="dragging" class="drop-overlay">
      <div class="drop-card">
        <b>松开即可上传文件或文件夹</b>
        <span>将上传到 {{ fm.state.path }}</span>
      </div>
    </div>
  </div>
</template>
