import { ref, reactive, computed } from 'vue'
import { isAbort } from '../storage/errors.js'
import { checkName, extOf } from '../utils/format.js'
import { toast } from './useToast.js'

const MAX_PARALLEL_FILES = 2
const ENSURE_CHUNK = 500 // 每次请求最多让服务端创建的目录数

const joinPath = (base, rel) => (rel ? (base === '/' ? '' : base) + '/' + rel : base)

/**
 * 上传队列：多文件并发（2 个文件同时传，每个文件内部 3 个分片并发）、暂停/继续/取消/重试，
 * 以及“整个文件夹”上传：先批量创建目录结构，再把每个文件按相对路径放进对应目录。
 *
 * “暂停”= 中止当前请求；“继续”= 重新调用 provider.upload，服务端告知已收到的分片，只补传缺失部分。
 * 因此 暂停恢复、断网重连、刷新页面后重新选择同一文件，走的是同一条断点续传路径。
 */
export function useUploadQueue(provider, { config, onTaskDone }) {
  const tasks = ref([])
  // 待启动队列：用游标出队（避免上万文件时 Array.shift 的 O(n)），任务对象是响应式代理
  const pendingQ = []
  let head = 0
  let running = 0
  let seq = 0

  const active = computed(() => tasks.value.some((t) => ['queued', 'uploading', 'retrying'].includes(t.status)))
  const stats = computed(() => {
    let total = 0
    let loaded = 0
    let count = 0
    let done = 0
    for (const t of tasks.value) {
      if (t.status === 'canceled') continue
      count++
      total += t.size
      if (t.status === 'done') {
        done++
        loaded += t.size
      } else loaded += t.loaded
    }
    return { count, done, percent: total ? Math.round((loaded / total) * 100) : count && done === count ? 100 : 0 }
  })

  function report(rejected) {
    if (!rejected.length) return
    if (rejected.length <= 3) for (const r of rejected) toast.error(`“${r.name}”${r.reason}`)
    else toast.error(`${rejected.length} 个文件未加入上传，例如“${rejected[0].name}”${rejected[0].reason}`)
  }

  /**
   * @param inputs   File，或 { file, path }（path 为相对 baseDir 的路径，如 "photos/2024/a.jpg"）
   * @param baseDir  上传到的目录
   * @param emptyDirs 需要一并创建的空文件夹（相对 baseDir）
   * @returns {Promise<{added:number, rejected:{name:string,reason:string}[]}>}
   */
  async function add(inputs, baseDir, { emptyDirs = [] } = {}) {
    // 配置还没加载完（刚打开页面就拖入）时现取一次，保证客户端预检不会被悄悄跳过
    const cfg = config.value ?? (await provider.getConfig().catch(() => null))
    const rejected = []
    const items = []
    const dirSet = new Set()

    for (const raw of inputs) {
      const file = raw.file ?? raw
      const path = raw.path ?? (file.webkitRelativePath || file.name)
      const segs = path.split('/')
      const nameErr = segs.map(checkName).find(Boolean) // 文件名与每一级文件夹名都要合法
      if (nameErr) {
        rejected.push({ name: path, reason: `无法上传：${nameErr}` })
        continue
      }
      const parts = file.name.toLowerCase().split('.').slice(1)
      const blocked = cfg?.blockedExtensions?.find((e) => parts.includes(e))
      if (blocked) {
        rejected.push({ name: path, reason: `不允许上传 .${blocked} 类型的文件` })
        continue
      }
      if (cfg && file.size > cfg.maxFileSize) {
        rejected.push({ name: path, reason: '超过单文件大小上限' })
        continue
      }
      const dir = joinPath(baseDir, segs.slice(0, -1).join('/'))
      if (segs.length > 1) dirSet.add(dir)
      items.push({ file, path, dir })
    }
    for (const d of emptyDirs) {
      const nameErr = d.split('/').map(checkName).find(Boolean)
      if (nameErr) rejected.push({ name: d, reason: `无法创建文件夹：${nameErr}` })
      else dirSet.add(joinPath(baseDir, d))
    }

    // 先建好目录树（批量、幂等）；建不出来的目录（如同名的是文件）连同其下的文件一起跳过
    const failedDirs = []
    const dirs = [...dirSet]
    for (let i = 0; i < dirs.length; i += ENSURE_CHUNK) {
      const slice = dirs.slice(i, i + ENSURE_CHUNK)
      try {
        failedDirs.push(...(await provider.ensureFolders(slice)).failed)
      } catch (e) {
        failedDirs.push(...slice.map((path) => ({ path, message: e.message })))
      }
    }

    let added = 0
    for (const it of items) {
      const bad = failedDirs.find((f) => it.dir === f.path || it.dir.startsWith(f.path + '/'))
      if (bad) {
        rejected.push({ name: it.path, reason: `无法上传：${bad.message}` })
        continue
      }
      const t = reactive({
        id: ++seq,
        file: it.file,
        dir: it.dir,
        name: it.file.name,
        displayName: it.path, // 面板里显示相对路径，文件夹上传时能区分同名文件
        size: it.file.size,
        ext: extOf(it.file.name),
        status: 'queued',
        loaded: 0,
        speed: 0,
        error: '',
        retry: null,
        uploadId: null,
        resultName: '',
        controller: null,
        abortReason: '',
        inQueue: true,
        _t: 0,
        _l: 0
      })
      tasks.value.push(t)
      pendingQ.push(t)
      added++
    }
    report(rejected)
    pump()
    return { added, rejected }
  }

  function nextQueued() {
    while (head < pendingQ.length) {
      const t = pendingQ[head++]
      t.inQueue = false
      if (t.status === 'queued') {
        if (head > 1024) {
          pendingQ.splice(0, head)
          head = 0
        }
        return t
      }
    }
    pendingQ.length = 0
    head = 0
    return null
  }

  function pump() {
    while (running < MAX_PARALLEL_FILES) {
      const t = nextQueued()
      if (!t) return
      run(t)
    }
  }

  async function run(t) {
    running++
    t.status = 'uploading'
    t.error = ''
    t.retry = null
    t.abortReason = ''
    t.speed = 0
    t._t = 0
    t.controller = new AbortController()
    try {
      const entry = await provider.upload(t.file, t.dir, {
        signal: t.controller.signal,
        onSession: (id) => (t.uploadId = id),
        onProgress: (loaded) => {
          if (t.status === 'retrying') t.status = 'uploading'
          t.retry = null
          t.loaded = loaded
          const now = performance.now()
          if (!t._t) {
            t._t = now
            t._l = loaded // 以续传起点为基准，避免把已上传部分算进速度
          } else if (now - t._t >= 700) {
            const inst = ((loaded - t._l) / (now - t._t)) * 1000
            t.speed = t.speed ? t.speed * 0.6 + inst * 0.4 : inst
            t._t = now
            t._l = loaded
          }
        },
        onRetry: (info) => {
          t.status = 'retrying'
          t.retry = info
          t.speed = 0
          t._t = 0
        }
      })
      t.status = 'done'
      t.loaded = t.size
      t.speed = 0
      t.retry = null
      t.resultName = entry.name
      onTaskDone?.(t, entry)
    } catch (e) {
      if (isAbort(e)) t.status = t.abortReason === 'cancel' ? 'canceled' : 'paused'
      else {
        t.status = 'error'
        t.error = e.message || '上传失败'
      }
      t.speed = 0
      t.retry = null
    } finally {
      t.controller = null
      running--
      pump()
    }
  }

  const find = (id) => tasks.value.find((t) => t.id === id)

  function pauseTask(t) {
    if (t.status === 'queued') t.status = 'paused'
    else if (t.controller) {
      t.abortReason = 'pause'
      t.controller.abort()
    }
  }

  function resumeTask(t) {
    if (t.status !== 'paused' && t.status !== 'error') return
    t.status = 'queued'
    if (!t.inQueue) {
      t.inQueue = true
      pendingQ.push(t)
    }
  }

  function cancelTask(t) {
    if (t.controller) {
      t.abortReason = 'cancel'
      t.controller.abort()
    } else if (t.status !== 'done') {
      t.status = 'canceled'
    }
    if (t.status !== 'done' && t.uploadId) provider.abortUpload(t.uploadId)
  }

  const pause = (id) => find(id) && pauseTask(find(id))
  const resume = (id) => {
    const t = find(id)
    if (t) (resumeTask(t), pump())
  }
  const cancel = (id) => find(id) && cancelTask(find(id))

  // ---- 批量（上传整个文件夹时最常用）----
  function pauseAll() {
    for (const t of tasks.value) if (['queued', 'uploading', 'retrying'].includes(t.status)) pauseTask(t)
  }
  function resumeAll() {
    for (const t of tasks.value) if (t.status === 'paused') resumeTask(t)
    pump()
  }
  function retryFailed() {
    for (const t of tasks.value) if (t.status === 'error') resumeTask(t)
    pump()
  }
  function cancelAll() {
    for (const t of tasks.value) if (!['done', 'canceled'].includes(t.status)) cancelTask(t)
  }

  function remove(id) {
    const t = find(id)
    if (t && !t.controller) tasks.value = tasks.value.filter((x) => x.id !== id)
  }

  function clearFinished() {
    tasks.value = tasks.value.filter((t) => !['done', 'canceled'].includes(t.status))
  }

  return { tasks, active, stats, add, pause, resume, cancel, remove, clearFinished, pauseAll, resumeAll, retryFailed, cancelAll }
}
