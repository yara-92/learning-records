import fs from 'node:fs/promises'
import { createReadStream, createWriteStream } from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { FsError, validateFileName, sniffFile } from './security.js'

const ID_RE = /^[a-f0-9]{32}$/

/**
 * 分片上传会话管理（与具体存储无关，只依赖 StorageProvider 接口）。
 *
 * 协议：
 *  start    → 会话 ID 由 (fingerprint, 目录, 文件名, 大小) 哈希得到，因此同一文件再次上传会命中同一会话，
 *             服务端返回已收到的分片列表，客户端只补传缺失部分（断点续传，刷新页面/断网/换天都可续）。
 *  chunk    → 每个分片先写临时文件再原子 rename；网络中断时不完整的分片不会被计入。
 *  complete → 校验分片齐全 → 顺序合并 → 大小校验 → 魔数嗅探 → provider.put；幂等（result.json）。
 */
export class UploadManager {
  constructor({ index, tmpDir, chunkSize, maxFileSize, ttlMs }) {
    Object.assign(this, { index, tmpDir, chunkSize, maxFileSize, ttlMs })
    this.completing = new Set()
  }

  async init() {
    await fs.mkdir(this.tmpDir, { recursive: true })
    await this.gc().catch(() => {})
    this.timer = setInterval(() => this.gc().catch(() => {}), 30 * 60 * 1000)
    this.timer.unref()
  }

  close() {
    clearInterval(this.timer)
  }

  _dir(id) {
    if (typeof id !== 'string' || !ID_RE.test(id)) throw new FsError(400, 'INVALID_UPLOAD_ID', '无效的上传 ID')
    return path.join(this.tmpDir, id)
  }

  /** 读取会话元数据；会话属于另一个用户时同样返回 404（不泄露其存在） */
  async _meta(id, userId) {
    const sdir = this._dir(id)
    let meta
    try {
      meta = JSON.parse(await fs.readFile(path.join(sdir, 'meta.json'), 'utf8'))
    } catch {
      throw new FsError(404, 'UPLOAD_NOT_FOUND', '上传会话不存在或已过期，请重新上传')
    }
    if (meta.userId !== userId) throw new FsError(404, 'UPLOAD_NOT_FOUND', '上传会话不存在或已过期，请重新上传')
    return { sdir, meta }
  }

  _total(meta) {
    return Math.ceil(meta.size / meta.chunkSize)
  }

  _expected(meta, index) {
    return Math.min(meta.chunkSize, meta.size - index * meta.chunkSize)
  }

  async _received(sdir, meta) {
    const names = await fs.readdir(sdir)
    const total = this._total(meta)
    const out = []
    await Promise.all(
      names.map(async (f) => {
        const m = /^(\d+)\.part$/.exec(f)
        if (!m) return
        const i = Number(m[1])
        if (i >= total) return
        const st = await fs.stat(path.join(sdir, f)).catch(() => null)
        if (st && st.size === this._expected(meta, i)) out.push(i)
      })
    )
    return out.sort((a, b) => a - b)
  }

  async start(svc, { dir = '/', name, size, fingerprint } = {}) {
    const n = validateFileName(name)
    if (!Number.isSafeInteger(size) || size < 0) throw new FsError(400, 'INVALID_SIZE', '文件大小无效')
    if (size > this.maxFileSize) throw new FsError(413, 'FILE_TOO_LARGE', `文件超过大小上限（${this.maxFileSize} 字节）`)
    if (typeof fingerprint !== 'string' || !fingerprint || fingerprint.length > 512) {
      throw new FsError(400, 'INVALID_FINGERPRINT', '缺少文件指纹')
    }
    const target = await svc.stat(dir)
    if (target.type !== 'folder') throw new FsError(400, 'NOT_A_FOLDER', '目标不是文件夹')

    // 会话 ID 含用户 ID：不同用户即使文件完全相同也不会共用会话
    const id = crypto.createHash('sha256').update(`${svc.userId}\n${fingerprint}\n${target.path}\n${n}\n${size}`).digest('hex').slice(0, 32)
    svc.assertQuota(size, id) // 已用 + 回收站 + 其它进行中上传的预占 + 本文件
    this.index.reserveUpload(svc.userId, id, size, Date.now())
    const sdir = this._dir(id)
    const metaPath = path.join(sdir, 'meta.json')
    let meta = null
    try {
      meta = JSON.parse(await fs.readFile(metaPath, 'utf8'))
    } catch {
      /* 新会话 */
    }
    // 已完成过的旧会话（同一文件再次上传）→ 清空重来
    if (meta && (await exists(path.join(sdir, 'result.json')))) {
      await fs.rm(sdir, { recursive: true, force: true })
      meta = null
    }
    if (!meta) {
      await fs.mkdir(sdir, { recursive: true })
      meta = { id, userId: svc.userId, dir: target.path, name: n, size, chunkSize: this.chunkSize, createdAt: Date.now() }
      await fs.writeFile(metaPath, JSON.stringify(meta))
    }
    return { uploadId: id, chunkSize: meta.chunkSize, totalChunks: this._total(meta), received: await this._received(sdir, meta) }
  }

  async status(svc, id) {
    const { sdir, meta } = await this._meta(id, svc.userId)
    return { uploadId: id, chunkSize: meta.chunkSize, totalChunks: this._total(meta), received: await this._received(sdir, meta) }
  }

  async writeChunk(svc, id, index, buf) {
    const { sdir, meta } = await this._meta(id, svc.userId)
    if (await exists(path.join(sdir, 'result.json'))) throw new FsError(409, 'ALREADY_COMPLETED', '该上传已完成')
    if (!Number.isInteger(index) || index < 0 || index >= this._total(meta)) throw new FsError(400, 'INVALID_CHUNK', '分片序号无效')
    if (!Buffer.isBuffer(buf) || buf.length !== this._expected(meta, index)) {
      throw new FsError(400, 'BAD_CHUNK_SIZE', `分片大小不符，期望 ${this._expected(meta, index)} 字节`)
    }
    const tmp = path.join(sdir, `${index}.${crypto.randomUUID()}.tmp`)
    try {
      await fs.writeFile(tmp, buf)
      await fs.rename(tmp, path.join(sdir, `${index}.part`)) // 原子落盘
    } catch (e) {
      if (e.code === 'ENOENT') throw new FsError(404, 'UPLOAD_NOT_FOUND', '上传会话已被取消或过期')
      throw e
    }
    const now = new Date()
    fs.utimes(sdir, now, now).catch(() => {})
    return { index }
  }

  async complete(svc, id) {
    const { sdir, meta } = await this._meta(id, svc.userId)
    const resultPath = path.join(sdir, 'result.json')
    try {
      return JSON.parse(await fs.readFile(resultPath, 'utf8')) // 幂等：客户端因断网重试 complete 时直接返回结果
    } catch {
      /* 尚未完成 */
    }
    if (this.completing.has(id)) throw new FsError(409, 'COMPLETING', '正在合并文件，请稍候')
    this.completing.add(id)
    try {
      const received = await this._received(sdir, meta)
      const total = this._total(meta)
      if (received.length !== total) {
        const have = new Set(received)
        const missing = Array.from({ length: total }, (_, i) => i).filter((i) => !have.has(i))
        throw new FsError(409, 'INCOMPLETE', `还有 ${missing.length} 个分片未上传`)
      }
      const assembled = path.join(sdir, 'assembled.bin')
      const out = createWriteStream(assembled)
      try {
        for (let i = 0; i < total; i++) await appendTo(out, path.join(sdir, `${i}.part`))
        await new Promise((res, rej) => out.end((e) => (e ? rej(e) : res())))
      } catch (e) {
        out.destroy()
        throw e
      }
      const st = await fs.stat(assembled)
      if (st.size !== meta.size) throw new FsError(400, 'SIZE_MISMATCH', '合并后的文件大小与声明不符')

      const fh = await fs.open(assembled, 'r')
      try {
        const head = Buffer.alloc(Math.min(64, st.size))
        if (head.length) await fh.read(head, 0, head.length, 0)
        sniffFile(head, meta.name)
      } catch (e) {
        await fh.close()
        await fs.rm(sdir, { recursive: true, force: true }) // 非法内容：直接丢弃整个会话
        this.index.releaseUpload(id)
        throw e
      }
      await fh.close()

      const entry = await svc.put(meta.dir, meta.name, assembled)
      // 删除分片，保留 meta + result 供幂等查询，随 TTL 清理
      await Promise.all(
        (await fs.readdir(sdir)).filter((f) => f !== 'meta.json').map((f) => fs.rm(path.join(sdir, f), { force: true }))
      )
      await fs.writeFile(resultPath, JSON.stringify(entry))
      this.index.releaseUpload(id)
      return entry
    } catch (e) {
      // 用户在合并过程中取消了上传（会话目录被删）：这是正常竞态，按“会话已不存在”处理，而不是 500
      if (e?.code === 'ENOENT') throw new FsError(404, 'UPLOAD_NOT_FOUND', '上传会话已被取消或过期')
      throw e
    } finally {
      this.completing.delete(id)
    }
  }

  async abort(svc, id) {
    await this._meta(id, svc.userId) // 校验归属
    this.index.releaseUpload(id)
    const dir = this._dir(id)
    // 取消时可能仍有分片正在写入，rm 偶发 ENOTEMPTY，重试几次
    for (let i = 0; i < 5; i++) {
      try {
        await fs.rm(dir, { recursive: true, force: true })
        return
      } catch (e) {
        if (e.code !== 'ENOTEMPTY' || i === 4) throw e
        await new Promise((r) => setTimeout(r, 80))
      }
    }
  }

  /** 清理超过 TTL 未活动的会话 */
  async gc() {
    const now = Date.now()
    this.index.gcUploads(now - this.ttlMs)
    for (const name of await fs.readdir(this.tmpDir)) {
      if (!ID_RE.test(name)) continue
      const p = path.join(this.tmpDir, name)
      const st = await fs.stat(p).catch(() => null)
      if (st && now - st.mtimeMs > this.ttlMs) await fs.rm(p, { recursive: true, force: true })
    }
  }
}

const exists = (p) => fs.access(p).then(() => true, () => false)

function appendTo(out, file) {
  return new Promise((resolve, reject) => {
    const rs = createReadStream(file)
    const onErr = (e) => reject(e)
    rs.once('error', onErr)
    out.once('error', onErr)
    rs.once('end', () => {
      out.off('error', onErr)
      resolve()
    })
    rs.pipe(out, { end: false })
  })
}
