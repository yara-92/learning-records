import { StorageProvider } from './StorageProvider.js'
import { ApiError, NetworkError } from './errors.js'
import { withRetry, abortError } from './retry.js'
import { http, requestJson } from '../api/http.js'

const CHUNK_CONCURRENCY = 3
const CHUNK_TIMEOUT = 120_000

/** 对接本项目 Node 后端（server/）的 Provider，含分片上传 + 断点续传 */
export class HttpStorageProvider extends StorageProvider {
  constructor(baseUrl = '/api') {
    super()
    this.base = baseUrl.replace(/\/$/, '')
    http.base = this.base
  }

  // ---- 基础请求（统一带 Cookie + CSRF 令牌，401 时通知 UI 回到登录页）----
  _json(method, url, body, signal) {
    return requestJson(method, url, body, signal)
  }

  getConfig() {
    return this._json('GET', '/config') // 不缓存：配额随登录用户而变
  }

  /** 分页列表：{ entries, total, offset, limit, hasMore } */
  list(path, { offset = 0, limit = 100, sortKey = 'name', sortDir = 'asc', foldersOnly = false } = {}) {
    const p = new URLSearchParams({ path, offset, limit, sort: sortKey, dir: sortDir })
    if (foldersOnly) p.set('type', 'folder') // 目标文件夹选择器只需要文件夹
    return this._json('GET', `/list?${p}`)
  }
  search({ q = '', category = '', offset = 0, limit = 100, sortKey = 'name', sortDir = 'asc' } = {}) {
    const p = new URLSearchParams({ q, category, offset, limit, sort: sortKey, dir: sortDir })
    return this._json('GET', `/search?${p}`)
  }
  createFolder(parentPath, name) {
    return this._json('POST', '/folders', { path: parentPath, name })
  }
  /** 批量 mkdir -p（幂等）。返回 { created, failed:[{path,message}] }，单个路径失败不影响其它 */
  ensureFolders(paths) {
    return this._json('POST', '/folders/ensure', { paths })
  }
  /** 批量移动，返回 { moved:[{from,to,renamed}], skipped:[{path,reason}], failed:[{path,message}] }；同名自动改名 */
  move(paths, dest) {
    return this._json('POST', '/move', { paths, dest })
  }
  /** 批量复制，返回 { copied:[{from,to,renamed}], failed }；复制到同一文件夹会生成 "name (1)" 副本 */
  copy(paths, dest) {
    return this._json('POST', '/copy', { paths, dest })
  }
  /** 为多选/文件夹生成打包计划，返回 { ticket, filename, count, totalSize, failed }；再用 zipUrl(ticket) 让浏览器下载 */
  prepareZip(paths) {
    return this._json('POST', '/zip', { paths })
  }
  zipUrl(ticket) {
    return `${this.base}/zip/${ticket}`
  }
  /** 删除 = 移入回收站，返回 { deleted, failed, trashIds } */
  remove(paths) {
    return this._json('POST', '/delete', { paths })
  }
  rename(path, newName) {
    return this._json('POST', '/rename', { path, newName })
  }
  usage() {
    return this._json('GET', '/usage')
  }
  reindex() {
    return this._json('POST', '/reindex', {})
  }

  // ---- 回收站 ----
  listTrash({ offset = 0, limit = 100 } = {}) {
    return this._json('GET', `/trash?offset=${offset}&limit=${limit}`)
  }
  restoreTrash(ids) {
    return this._json('POST', '/trash/restore', { ids })
  }
  purgeTrash(ids) {
    return this._json('POST', '/trash/purge', { ids })
  }
  emptyTrash() {
    return this._json('POST', '/trash/empty', {})
  }

  downloadUrl(path) {
    return `${this.base}/files/download?path=${encodeURIComponent(path)}`
  }
  previewUrl(path, version = '') {
    return `${this.base}/files/preview?path=${encodeURIComponent(path)}&v=${version}`
  }

  async readText(path, maxBytes = 512 * 1024) {
    let res
    try {
      res = await fetch(this.previewUrl(path), { headers: { Range: `bytes=0-${maxBytes - 1}` } })
    } catch {
      throw new NetworkError()
    }
    if (!res.ok && res.status !== 206) throw new ApiError(res.status, 'READ_FAILED', '无法读取文件内容')
    const total = Number(/\/(\d+)$/.exec(res.headers.get('Content-Range') || '')?.[1])
    return { text: await res.text(), truncated: res.status === 206 && total > maxBytes }
  }

  // ---- 分片上传 / 断点续传 ----
  abortUpload(uploadId) {
    return this._json('DELETE', `/uploads/${uploadId}`).catch(() => {})
  }

  async upload(file, dir, { onProgress = () => {}, onRetry = () => {}, onSession = () => {}, signal } = {}) {
    // 指纹决定会话：同一文件（名称+大小+修改时间）重新上传会命中同一会话 → 只补传缺失分片
    const fingerprint = `${file.name}|${file.size}|${file.lastModified}`
    const retryOpts = { signal, onRetry }

    const session = await withRetry(
      () => this._json('POST', '/uploads', { dir, name: file.name, size: file.size, fingerprint }, signal),
      retryOpts
    )
    const { uploadId, chunkSize, totalChunks } = session
    onSession(uploadId)

    const done = new Set(session.received)
    const sizeOf = (i) => Math.min(chunkSize, file.size - i * chunkSize)
    let base = 0
    for (const i of done) base += sizeOf(i)
    const inflight = new Map()
    const report = () => {
      let n = base
      for (const v of inflight.values()) n += v
      onProgress(Math.min(n, file.size), file.size)
    }
    report()

    const pending = []
    for (let i = 0; i < totalChunks; i++) if (!done.has(i)) pending.push(i)

    // 内部控制器：任一分片最终失败时，立即中止其它并发分片
    const internal = new AbortController()
    const onOuterAbort = () => internal.abort()
    signal?.addEventListener('abort', onOuterAbort, { once: true })
    if (signal?.aborted) internal.abort()

    let cursor = 0
    let firstError = null
    const worker = async () => {
      while (!firstError) {
        const i = pending[cursor++]
        if (i === undefined) return
        const blob = file.slice(i * chunkSize, i * chunkSize + sizeOf(i))
        try {
          await withRetry(
            () => {
              inflight.set(i, 0)
              return this._putChunk(`/uploads/${uploadId}/chunks/${i}`, blob, internal.signal, (l) => {
                inflight.set(i, l)
                report()
              })
            },
            { signal: internal.signal, onRetry }
          )
        } catch (e) {
          firstError ??= e
          internal.abort()
          return
        }
        inflight.delete(i)
        base += blob.size
        report()
      }
    }
    try {
      await Promise.all(Array.from({ length: Math.min(CHUNK_CONCURRENCY, pending.length) }, worker))
    } finally {
      signal?.removeEventListener('abort', onOuterAbort)
    }
    if (firstError) throw signal?.aborted ? abortError() : firstError

    // 合并（服务端幂等：断网后重试也安全）
    const entry = await withRetry(() => this._json('POST', `/uploads/${uploadId}/complete`, {}, signal), retryOpts)
    onProgress(file.size, file.size)
    return entry
  }

  /** 用 XHR 才能拿到上传进度事件 */
  _putChunk(url, blob, signal, onProgress) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(abortError())
      const xhr = new XMLHttpRequest()
      const cleanup = () => signal?.removeEventListener('abort', onAbort)
      const onAbort = () => {
        xhr.abort()
        cleanup()
        reject(abortError())
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      xhr.open('PUT', this.base + url)
      xhr.timeout = CHUNK_TIMEOUT
      xhr.setRequestHeader('Content-Type', 'application/octet-stream')
      if (http.csrf) xhr.setRequestHeader('X-CSRF-Token', http.csrf)
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded)
      xhr.onload = () => {
        cleanup()
        if (xhr.status >= 200 && xhr.status < 300) return resolve()
        let err = null
        try {
          err = JSON.parse(xhr.responseText)?.error
        } catch {
          /* 非 JSON 响应 */
        }
        const apiErr = new ApiError(xhr.status, err?.code || 'ERROR', err?.message || `分片上传失败（${xhr.status}）`)
        if (xhr.status === 401) http.onUnauthorized?.(apiErr)
        reject(apiErr)
      }
      xhr.onerror = () => (cleanup(), reject(new NetworkError()))
      xhr.ontimeout = () => (cleanup(), reject(new NetworkError('上传超时')))
      xhr.send(blob)
    })
  }
}
