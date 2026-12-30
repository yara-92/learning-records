import { reactive, ref, computed } from 'vue'
import { toast } from './useToast.js'
import { prompt, confirm } from './useDialog.js'
import { pickFolder } from './usePicker.js'
import { checkName, formatSize } from '../utils/format.js'
import { parentOf, baseName } from '../utils/paths.js'

/** 文件管理核心状态：目录浏览 / 搜索 / 分类 / 服务端排序 + 分页（无限滚动）/ 回收站 / 选择 / 增删改 */
export function useFileManager(provider) {
  const state = reactive({
    view: 'files', // 'files' | 'trash'
    path: '/',
    entries: [], // 已加载的页（顺序由服务端排序决定）
    total: 0,
    hasMore: false,
    loading: true, // 首屏在数据返回前显示“正在加载”，而不是闪一下“空文件夹”
    loadingMore: false,
    error: '',
    query: '',
    category: 'all',
    sortKey: 'name',
    sortDir: 'asc',
    working: '' // 正在进行的长操作（复制/移动/打包）的提示文字
  })
  const trash = reactive({ items: [], total: 0, hasMore: false, loading: false })
  const selected = ref([])
  const config = ref(null)
  const usage = ref(null)

  const mode = computed(() => {
    if (state.view === 'trash') return 'trash'
    return state.query.trim() || state.category !== 'all' ? 'search' : 'browse'
  })
  const pageSize = computed(() => config.value?.pageSize || 100)
  const retentionDays = computed(() => config.value?.trashRetentionDays || 30)

  const selectedEntries = computed(() => {
    const set = new Set(selected.value)
    return state.entries.filter((e) => set.has(e.path))
  })

  // ---------- 加载 ----------
  let seq = 0
  async function load({ silent = false, append = false } = {}) {
    if (mode.value === 'trash') return loadTrash()
    const my = ++seq
    if (!silent) state.loading = true
    state.error = ''
    try {
      // 静默刷新（上传完成、重命名等）保持已加载的条数，避免滚动位置和已翻的页被重置
      const limit = !append && silent ? Math.min(500, Math.max(pageSize.value, state.entries.length)) : pageSize.value
      const opts = { offset: append ? state.entries.length : 0, limit, sortKey: state.sortKey, sortDir: state.sortDir }
      const r =
        mode.value === 'search'
          ? await provider.search({ q: state.query.trim(), category: state.category === 'all' ? '' : state.category, ...opts })
          : await provider.list(state.path, opts)
      if (my !== seq) return
      if (append) {
        const have = new Set(state.entries.map((e) => e.path))
        state.entries = [...state.entries, ...r.entries.filter((e) => !have.has(e.path))]
      } else {
        state.entries = r.entries
      }
      state.total = r.total
      state.hasMore = r.hasMore
      const alive = new Set(state.entries.map((e) => e.path))
      selected.value = selected.value.filter((p) => alive.has(p))
    } catch (e) {
      if (my !== seq) return
      if (e.code === 'NOT_FOUND' && state.path !== '/' && mode.value === 'browse') {
        state.path = '/'
        return load()
      }
      state.error = e.message
      state.entries = []
      state.total = 0
      state.hasMore = false
    } finally {
      if (my === seq) state.loading = false
    }
  }

  /** 无限滚动：追加下一页 */
  async function loadMore() {
    if (mode.value === 'trash' || !state.hasMore || state.loading || state.loadingMore) return
    state.loadingMore = true
    try {
      await load({ append: true, silent: true })
    } finally {
      state.loadingMore = false
    }
  }

  async function loadTrash() {
    trash.loading = true
    state.error = ''
    try {
      const r = await provider.listTrash({ offset: 0, limit: 500 })
      trash.items = r.items
      trash.total = r.total
      trash.hasMore = r.hasMore
    } catch (e) {
      state.error = e.message
    } finally {
      trash.loading = false
    }
  }

  async function refreshUsage() {
    try {
      usage.value = await provider.usage()
    } catch {
      /* 统计失败不影响主流程 */
    }
  }

  async function init() {
    try {
      config.value = await provider.getConfig()
    } catch (e) {
      state.error = `无法连接后端：${e.message}`
    }
    await Promise.all([load(), refreshUsage()])
  }

  // ---------- 视图切换 ----------
  function navigate(path) {
    state.view = 'files'
    state.query = ''
    state.category = 'all'
    state.path = path
    selected.value = []
    return load()
  }

  function setCategory(key) {
    state.view = 'files'
    state.category = key
    selected.value = []
    return load()
  }

  function showTrash() {
    state.view = 'trash'
    state.query = ''
    state.category = 'all'
    selected.value = []
    return loadTrash()
  }

  let timer = null
  function setQuery(q) {
    state.query = q
    if (q.trim()) state.view = 'files'
    clearTimeout(timer)
    timer = setTimeout(() => {
      selected.value = []
      load()
    }, 300)
  }

  /** 排序由服务端完成（分页后前端无法对全量数据排序），切换时回到第一页 */
  function setSort(key) {
    if (state.sortKey === key) state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc'
    else {
      state.sortKey = key
      state.sortDir = key === 'name' ? 'asc' : 'desc'
    }
    return load()
  }

  // ---------- 选择（仅针对已加载的条目）----------
  const toggleSelect = (p) => {
    selected.value = selected.value.includes(p) ? selected.value.filter((x) => x !== p) : [...selected.value, p]
  }
  const selectOnly = (p) => (selected.value = [p])
  const toggleAll = () => {
    selected.value = selected.value.length === state.entries.length ? [] : state.entries.map((e) => e.path)
  }
  const clearSelection = () => (selected.value = [])

  // ---------- 文件操作 ----------
  const reloadAll = () => Promise.all([load({ silent: true }), refreshUsage()])

  async function createFolder() {
    const name = await prompt({ title: '新建文件夹', placeholder: '文件夹名称', confirmText: '创建', validate: checkName })
    if (name == null) return
    try {
      await provider.createFolder(state.path, name)
      toast.success(`已创建文件夹“${name}”`)
      await reloadAll()
    } catch (e) {
      toast.error(e.message)
    }
  }

  async function renameEntry(entry) {
    const name = await prompt({
      title: entry.type === 'folder' ? '重命名文件夹' : '重命名文件',
      value: entry.name,
      confirmText: '重命名',
      validate: (v) => checkName(v) || (v.trim() === entry.name ? '名称未改变' : '')
    })
    if (name == null) return
    try {
      await provider.rename(entry.path, name)
      toast.success('已重命名')
      await reloadAll()
    } catch (e) {
      toast.error(e.message)
    }
  }

  /** 删除 = 移入回收站；提示条上带“撤销” */
  async function deleteEntries(entries) {
    if (!entries.length) return
    const one = entries.length === 1 ? `“${entries[0].name}”` : `选中的 ${entries.length} 项`
    const ok = await confirm({
      title: '移入回收站',
      message: `${one}将移入回收站，${retentionDays.value} 天内可以还原，之后自动清除。`,
      confirmText: '移入回收站',
      danger: true
    })
    if (!ok) return
    try {
      const r = await provider.remove(entries.map((e) => e.path))
      if (r.deleted.length) {
        toast.success(`已将 ${r.deleted.length} 项移入回收站`, {
          ms: 8000,
          action: { label: '撤销', run: () => restoreByIds(r.trashIds, { quiet: true }) }
        })
      }
      if (r.failed.length) toast.error(`${r.failed.length} 项删除失败：${r.failed[0].message}`)
    } catch (e) {
      toast.error(e.message)
    }
    await reloadAll()
  }

  /** 让浏览器原生下载一个 URL（流式、出现在浏览器的下载列表里） */
  function triggerDownload(url) {
    const a = document.createElement('a')
    a.href = url
    a.rel = 'noopener'
    document.body.appendChild(a)
    a.click()
    a.remove()
  }

  function download(entry) {
    triggerDownload(provider.downloadUrl(entry.path))
  }

  /** 单个文件直接下载；多选或文件夹 → 服务端流式打包成 zip（保留目录结构） */
  async function downloadEntries(entries) {
    if (!entries.length) return
    if (entries.length === 1 && entries[0].type === 'file') return download(entries[0])
    state.working = '正在准备打包…'
    try {
      const r = await provider.prepareZip(entries.map((e) => e.path))
      if (r.failed?.length) toast.error(`${r.failed.length} 项无法打包：${r.failed[0].message}`)
      toast.info(`开始下载 ${r.filename}（${r.count} 个文件，约 ${formatSize(r.totalSize)}）`)
      triggerDownload(provider.zipUrl(r.ticket))
    } catch (e) {
      toast.error(e.message)
    } finally {
      state.working = ''
    }
  }

  // ---------- 移动 / 复制 ----------
  const entryByPath = (p) => state.entries.find((e) => e.path === p) ?? { path: p, name: baseName(p), type: 'file' }

  /**
   * 移动或复制。不传 dest 时弹出“目标文件夹选择器”；拖拽到文件夹时直接传入 dest。
   * 移动成功后提示条带“撤销”（按原来的上级文件夹移回去）。
   */
  async function transfer(kind, items, destArg = null) {
    if (!items.length) return
    const verb = kind === 'move' ? '移动' : '复制'
    let dest = destArg
    if (dest == null) {
      const parents = new Set(items.map((e) => parentOf(e.path)))
      dest = await pickFolder({
        title: items.length === 1 ? `${verb}“${items[0].name}”到…` : `${verb} ${items.length} 项到…`,
        confirmText: `${verb}到此处`,
        startPath: mode.value === 'browse' ? state.path : [...parents][0],
        exclude: items.filter((e) => e.type === 'folder').map((e) => e.path),
        blockSame: kind === 'move' && parents.size === 1 ? [...parents][0] : null
      })
      if (dest == null) return
    }
    state.working = `正在${verb} ${items.length} 项…`
    let r
    try {
      const paths = items.map((e) => e.path)
      r = kind === 'move' ? await provider.move(paths, dest) : await provider.copy(paths, dest)
    } catch (e) {
      toast.error(e.message)
      return
    } finally {
      state.working = ''
    }
    const done = kind === 'move' ? r.moved : r.copied
    const renamed = done.filter((x) => x.renamed).length
    if (done.length) {
      toast.success(`已${verb} ${done.length} 项到 ${dest}${renamed ? `（${renamed} 项因同名已自动重命名）` : ''}`, kind === 'move' ? { ms: 8000, action: { label: '撤销', run: () => undoMove(r.moved) } } : {})
    } else if (r.skipped?.length && !r.failed.length) toast.info('所选项目已经在该文件夹中')
    if (r.failed.length) toast.error(`${r.failed.length} 项${verb}失败：${r.failed[0].message}`)
    selected.value = []
    await reloadAll()
  }

  async function undoMove(moved) {
    const byParent = new Map()
    for (const m of moved) {
      const p = parentOf(m.from)
      if (!byParent.has(p)) byParent.set(p, [])
      byParent.get(p).push(m.to)
    }
    try {
      for (const [p, paths] of byParent) await provider.move(paths, p)
      toast.success('已撤销移动')
    } catch (e) {
      toast.error(`撤销失败：${e.message}`)
    }
    await reloadAll()
  }

  // ---------- 回收站操作 ----------
  async function restoreByIds(ids, { quiet = false } = {}) {
    try {
      const r = await provider.restoreTrash(ids)
      if (!quiet && r.restored.length) {
        toast.success(r.restored.length === 1 ? `已还原到 ${r.restored[0].path}` : `已还原 ${r.restored.length} 项`)
      } else if (quiet && r.restored.length) toast.success('已撤销删除')
      if (r.failed.length) toast.error(`${r.failed.length} 项还原失败：${r.failed[0].message}`)
    } catch (e) {
      toast.error(e.message)
    }
    await Promise.all([mode.value === 'trash' ? loadTrash() : load({ silent: true }), refreshUsage()])
  }

  const restoreTrashItems = (items) => restoreByIds(items.map((i) => i.id))

  async function purgeTrashItems(items) {
    const ok = await confirm({
      title: '永久删除',
      message: `“${items.length === 1 ? items[0].name : items.length + ' 个项目'}”将被永久删除，无法恢复。`,
      confirmText: '永久删除',
      danger: true
    })
    if (!ok) return
    try {
      await provider.purgeTrash(items.map((i) => i.id))
      toast.success('已永久删除')
    } catch (e) {
      toast.error(e.message)
    }
    await Promise.all([loadTrash(), refreshUsage()])
  }

  async function emptyTrash() {
    if (!trash.total) return
    const ok = await confirm({
      title: '清空回收站',
      message: `回收站中的 ${trash.total} 个项目将被永久删除，无法恢复。`,
      confirmText: '清空',
      danger: true
    })
    if (!ok) return
    try {
      const r = await provider.emptyTrash()
      toast.success(`已永久删除 ${r.purged.length} 项`)
    } catch (e) {
      toast.error(e.message)
    }
    await Promise.all([loadTrash(), refreshUsage()])
  }

  async function reindex() {
    try {
      const r = await provider.reindex()
      toast.success(`索引已重建，共 ${r.indexed} 项`)
      await reloadAll()
    } catch (e) {
      toast.error(e.message)
    }
  }

  let refreshTimer = null
  /** 上传完成后合并刷新（多个文件接连完成时只刷新一次） */
  function scheduleRefresh() {
    clearTimeout(refreshTimer)
    refreshTimer = setTimeout(() => {
      if (mode.value !== 'trash') load({ silent: true })
      refreshUsage()
    }, 350)
  }

  return {
    state, trash, selected, selectedEntries, config, usage, mode, retentionDays,
    init, load, loadMore, navigate, setCategory, showTrash, setQuery, setSort,
    toggleSelect, selectOnly, toggleAll, clearSelection,
    createFolder, renameEntry, deleteEntries, download, downloadEntries, transfer, entryByPath, refreshUsage, scheduleRefresh,
    restoreTrashItems, purgeTrashItems, emptyTrash, restoreByIds, reindex
  }
}
