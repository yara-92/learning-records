import { openDb } from './db.js'
import { MetaIndex } from './metaIndex.js'
import { AuthService } from './auth.js'
import { createProvider } from './storage/index.js'
import { FileService } from './fileService.js'
import { UploadManager } from './uploads.js'
import { TicketStore } from './tickets.js'

/** 装配所有服务；测试与正式入口共用 */
export async function createContext(config) {
  const db = openDb(config.dbPath)
  const provider = await createProvider(config)
  const index = new MetaIndex(db)
  const auth = new AuthService({ db, config })
  const uploads = new UploadManager({
    index,
    tmpDir: config.tmpDir,
    chunkSize: config.chunkSize,
    maxFileSize: config.maxFileSize,
    ttlMs: config.sessionTtlMs
  })
  await uploads.init()
  const tickets = new TicketStore({ ttlMs: config.zipTicketTtlMs })

  const retentionMs = config.trashRetentionDays * 24 * 60 * 60 * 1000
  const pending = new Map()

  async function build(user) {
    const scoped = await provider.forUser(user.id)
    const svc = new FileService({
      userId: user.id,
      provider: scoped,
      index,
      quotaBytes: user.quotaBytes,
      retentionMs,
      uploadTtlMs: config.sessionTtlMs,
      limits: { copyMaxEntries: config.copyMaxEntries, zipMaxFiles: config.zipMaxFiles, zipMaxBytes: config.zipMaxBytes }
    })
    if (!user.indexedAt) {
      await svc.reindex() // 新用户 / 从 v1 升级：首次访问时建立索引
      auth.markIndexed(user.id)
    }
    return svc
  }

  /** 取得某用户的 FileService（按用户缓存） */
  async function svcFor(user) {
    let p = pending.get(user.id)
    if (!p) {
      p = build(user)
      pending.set(user.id, p)
      p.catch(() => pending.delete(user.id))
    }
    const svc = await p
    svc.quotaBytes = user.quotaBytes
    return svc
  }

  /** 定时维护：清理过期会话、过期回收站条目、过期上传分片 */
  async function maintenance() {
    auth.purgeExpired()
    for (const t of index.expiredTrash(Date.now())) {
      try {
        const user = auth.getUserById(t.user_id)
        if (user) await (await svcFor(user)).purgeTrash([t.id])
        else index.deleteTrash(t.id)
      } catch (e) {
        console.error('清理回收站失败', t.id, e.message)
      }
    }
    await uploads.gc()
    await provider.sweepTemp?.().catch((e) => console.error('sweepTemp', e.message))
  }
  const timer = setInterval(() => maintenance().catch((e) => console.error('maintenance', e)), 60 * 60 * 1000)
  timer.unref()

  return {
    config, db, provider, index, auth, uploads, tickets, svcFor, maintenance,
    close() {
      clearInterval(timer)
      uploads.close()
      tickets.close()
      auth.close()
      db.close()
    }
  }
}
