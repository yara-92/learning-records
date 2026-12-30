/**
 * 读取用户拖入 / 选择的文件夹，得到“带相对路径的文件列表 + 空文件夹列表”。
 *
 * 拖拽：使用 DataTransferItem.webkitGetAsEntry()（Chrome / Edge / Firefox / Safari 均支持）。
 *   ⚠️ 必须在 drop 事件的同步阶段调用 readDataTransfer()，事件结束后 DataTransferItem 会失效；
 *      之后的异步遍历 collect() 只使用已经取出的 entry，不再碰 DataTransfer。
 * 选择：<input type="file" webkitdirectory> 给出 file.webkitRelativePath，同步处理即可（浏览器不会给出空文件夹）。
 *
 * 约定：
 *  - 路径用 "/" 分隔、不以 "/" 开头，且包含最外层文件夹名，如 "photos/2024/a.jpg"。
 *  - 名称以 "." 开头的文件/文件夹（.git、.DS_Store…）一律跳过（服务端也不允许此类名称）。
 *  - 文件数量超过上限时停止遍历并标记 truncated，避免一次性读取巨大目录树卡死页面。
 */
export const MAX_FILES = 10000
const FILE_PARALLEL = 64 // 同一目录内并行读取 File 对象的数量

/** 同步阶段：把 DataTransfer 里的条目固定下来 */
export function readDataTransfer(dt) {
  const sources = []
  for (const item of [...(dt?.items || [])]) {
    if (item.kind !== 'file') continue
    const entry = item.webkitGetAsEntry?.() ?? null
    // 目录的 getAsFile() 是个无意义的空 File，只对“非目录”保留，作为不支持 entry API 时的兜底
    const file = entry?.isDirectory ? null : item.getAsFile?.() ?? null
    if (entry || file) sources.push({ entry, file })
  }
  // 极老的浏览器没有 items：退回 files
  if (!sources.length && dt?.files?.length) for (const file of dt.files) sources.push({ entry: null, file })
  return sources
}

const newAcc = () => ({ files: [], emptyDirs: [], hidden: 0, unreadable: 0, truncated: false })

/** 异步阶段：递归遍历 */
export async function collect(sources, { maxFiles = MAX_FILES, onProgress } = {}) {
  const acc = newAcc()
  const ctx = { acc, maxFiles, onProgress }
  for (const { entry, file } of sources) {
    if (acc.truncated) break
    if (entry) await walk(entry, '', ctx)
    else if (file) addFile(file, file.name, ctx)
  }
  return acc
}

/** <input webkitdirectory> / 普通多选：同步处理 */
export function collectFromFileList(list, { maxFiles = MAX_FILES } = {}) {
  const acc = newAcc()
  for (const file of list || []) {
    addFile(file, file.webkitRelativePath || file.name, { acc, maxFiles })
    if (acc.truncated) break
  }
  return acc
}

function addFile(file, path, { acc, maxFiles, onProgress }) {
  if (path.split('/').some((s) => s.startsWith('.'))) {
    acc.hidden++
    return false
  }
  if (acc.files.length >= maxFiles) {
    acc.truncated = true
    return false
  }
  acc.files.push({ file, path })
  onProgress?.(acc.files.length)
  return true
}

/** @returns {Promise<number>} 该条目下保留（未被跳过）的条目数 */
async function walk(entry, prefix, ctx) {
  const { acc } = ctx
  if (acc.truncated) return 0
  const path = prefix ? `${prefix}/${entry.name}` : entry.name
  if (entry.name.startsWith('.')) {
    acc.hidden++
    return 0
  }
  if (entry.isFile) {
    try {
      return addFile(await fileOf(entry), path, ctx) ? 1 : 0
    } catch {
      acc.unreadable++
      return 0
    }
  }
  if (!entry.isDirectory) return 0

  let children
  try {
    children = await readAll(entry.createReader())
  } catch {
    acc.unreadable++
    return 0
  }
  let kept = 0
  const files = children.filter((c) => c.isFile)
  const dirs = children.filter((c) => c.isDirectory)
  for (let i = 0; i < files.length && !acc.truncated; i += FILE_PARALLEL) {
    const counts = await Promise.all(files.slice(i, i + FILE_PARALLEL).map((f) => walk(f, path, ctx)))
    kept += counts.reduce((a, b) => a + b, 0)
  }
  for (const d of dirs) {
    if (acc.truncated) break
    kept += await walk(d, path, ctx)
  }
  if (kept === 0 && !acc.truncated) acc.emptyDirs.push(path) // 真正的空文件夹（或只含被跳过的隐藏文件）
  return kept + 1
}

const fileOf = (entry) => new Promise((resolve, reject) => entry.file(resolve, reject))

/** readEntries 每次最多返回约 100 条，必须循环直到返回空数组 */
async function readAll(reader) {
  const all = []
  for (;;) {
    const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject))
    if (!batch.length) return all
    all.push(...batch)
  }
}
