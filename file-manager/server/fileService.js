import crypto from 'node:crypto'
import { FsError, splitPath, toVirtual } from './security.js'

/**
 * 面向“单个用户”的文件服务：把 Provider（字节存取）与 MetaIndex（元数据）组合起来。
 * 约定：先改存储、成功后再改索引；索引与磁盘不一致时可用 reindex() 以磁盘为准重建。
 */
export class FileService {
  constructor({ userId, provider, index, quotaBytes, retentionMs, uploadTtlMs, limits = {} }) {
    Object.assign(this, { userId, provider, index, quotaBytes, retentionMs, uploadTtlMs })
    this.copyMaxEntries = limits.copyMaxEntries ?? 50000
    this.zipMaxFiles = limits.zipMaxFiles ?? 20000
    this.zipMaxBytes = limits.zipMaxBytes ?? 0
  }

  // ---------- 读：全部走索引，不碰磁盘 ----------
  _folder(path) {
    const segs = splitPath(path)
    const vp = toVirtual(segs)
    if (segs.length) {
      const row = this.index.get(this.userId, vp)
      if (!row) throw new FsError(404, 'NOT_FOUND', '文件夹不存在')
      if (row.type !== 'folder') throw new FsError(400, 'NOT_A_FOLDER', '不是文件夹')
    }
    return vp
  }

  list(path = '/', opts) {
    const vp = this._folder(path)
    return { path: vp, ...this.index.list(this.userId, vp, opts) }
  }

  search(opts) {
    return this.index.search(this.userId, opts)
  }

  usage() {
    const u = this.index.usage(this.userId)
    const used = u.filesSize + u.trashSize // 回收站也占配额，清空后才释放
    return { ...u, used, quota: this.quotaBytes, free: Math.max(0, this.quotaBytes - used) }
  }

  /** 权威信息（下载、上传前检查）：读磁盘 */
  stat(path) {
    return this.provider.stat(path)
  }

  openRead(path, range) {
    return this.provider.openRead(path, range)
  }

  assertQuota(size, excludeUploadId = '') {
    const reserved = this.index.reservedUploads(this.userId, excludeUploadId, Date.now() - this.uploadTtlMs)
    if (this.usage().used + reserved + size > this.quotaBytes) throw new FsError(507, 'QUOTA_EXCEEDED', '存储空间不足（回收站也占用空间，可清空后重试）')
  }

  // ---------- 写 ----------
  async mkdir(parent, name) {
    const e = await this.provider.mkdir(parent, name)
    this.index.upsert(this.userId, e)
    return e
  }

  /**
   * 批量确保文件夹存在（mkdir -p，幂等）：上传整个文件夹前先一次性建好目录结构。
   * 单个路径失败（如同名的是文件、名称非法）不影响其它路径，失败项原样返回。
   */
  async ensureFolders(paths) {
    const failed = []
    let created = 0
    for (const p of new Set(paths)) {
      try {
        const segs = splitPath(p)
        if (segs.length > 32) throw new FsError(400, 'TOO_DEEP', '文件夹层级过深（最多 32 层）')
        if (!segs.length) continue
        for (const e of await this.provider.mkdirp(toVirtual(segs))) {
          this.index.upsert(this.userId, e)
          created++
        }
      } catch (e) {
        failed.push({ path: p, code: e.code || 'ERROR', message: e instanceof FsError ? e.message : '创建失败' })
        if (!(e instanceof FsError)) console.error(e)
      }
    }
    return { created, failed }
  }

  async rename(path, newName) {
    const oldPath = toVirtual(splitPath(path))
    const e = await this.provider.rename(oldPath, newName)
    if (e.path !== oldPath) this.index.rename(this.userId, oldPath, e)
    return e
  }

  async put(dir, name, srcPath) {
    const e = await this.provider.put(dir, name, srcPath)
    this.index.upsert(this.userId, e)
    return e
  }

  // ---------- 回收站 ----------
  /**
   * 规范化一批路径并去掉“祖先也在选中列表里”的子项（父文件夹会带着子项一起处理）。
   * 非法路径记入 failed，不影响其它路径。
   */
  _topLevel(paths, failed, rootError) {
    const norm = []
    for (const p of paths) {
      try {
        if (typeof p !== 'string') throw new FsError(400, 'INVALID_PATH', '路径无效')
        const segs = splitPath(p)
        if (!segs.length) throw new FsError(403, rootError.code, rootError.message)
        norm.push(toVirtual(segs))
      } catch (e) {
        failed.push({ path: p, code: e.code || 'ERROR', message: e instanceof FsError ? e.message : '路径无效' })
      }
    }
    const set = new Set(norm)
    const top = norm.filter((p) => {
      for (let i = p.lastIndexOf('/'); i > 0; i = p.lastIndexOf('/', i - 1)) if (set.has(p.slice(0, i))) return false
      return true
    })
    return [...new Set(top)]
  }

  /** 删除 = 移入回收站。若同时选中了父文件夹和其子项，只处理父文件夹 */
  async trashPaths(paths) {
    const deleted = []
    const failed = []
    const trashIds = []
    for (const p of this._topLevel(paths, failed, { code: 'CANNOT_DELETE_ROOT', message: '不能删除根目录' })) {
      try {
        const entry = await this.provider.stat(p)
        const id = crypto.randomBytes(16).toString('hex')
        await this.provider.moveToTrash(entry.path, id)
        const now = Date.now()
        this.index.moveToTrash(this.userId, entry, id, now, now + this.retentionMs)
        deleted.push(entry.path)
        trashIds.push(id)
      } catch (e) {
        failed.push({ path: p, code: e.code || 'ERROR', message: e instanceof FsError ? e.message : '删除失败' })
        if (!(e instanceof FsError)) console.error(e)
      }
    }
    return { deleted, failed, trashIds }
  }

  // ---------- 移动 / 复制 ----------
  async _destFolder(dest) {
    const destPath = toVirtual(splitPath(dest)) // 非法目标路径：整体拒绝
    const d = await this.provider.stat(destPath)
    if (d.type !== 'folder') throw new FsError(400, 'NOT_A_FOLDER', '目标不是文件夹')
    return destPath
  }

  /**
   * 批量移动。名称冲突自动改名；已在目标文件夹的项目跳过；不能把文件夹移进自己或子孙里。
   * 单项失败不影响其它项，逐项返回结果。
   */
  async moveMany(paths, dest) {
    const moved = []
    const skipped = []
    const failed = []
    const destPath = await this._destFolder(dest)
    for (const p of this._topLevel(paths, failed, { code: 'CANNOT_MOVE_ROOT', message: '不能移动根目录' })) {
      try {
        const entry = await this.provider.stat(p)
        if (entry.parent === destPath) {
          skipped.push({ path: p, reason: '已经在目标文件夹中' })
          continue
        }
        if (entry.type === 'folder' && (destPath === entry.path || destPath.startsWith(entry.path + '/'))) {
          throw new FsError(400, 'INVALID_MOVE', '不能把文件夹移动到它自己或其子文件夹中')
        }
        const e = await this.provider.move(entry.path, destPath)
        this.index.rename(this.userId, entry.path, e) // 整棵子树的 path/parent 前缀一次更新
        moved.push({ from: entry.path, to: e.path, renamed: e.name !== entry.name })
      } catch (e) {
        failed.push({ path: p, code: e.code || 'ERROR', message: e instanceof FsError ? e.message : '移动失败' })
        if (!(e instanceof FsError)) console.error(e)
      }
    }
    return { moved, skipped, failed }
  }

  /** 批量复制：复制前检查配额与数量上限；复制到同一文件夹会生成 "name (1)" 副本 */
  async copyMany(paths, dest) {
    const copied = []
    const failed = []
    const destPath = await this._destFolder(dest)
    let bytes = 0
    for (const p of this._topLevel(paths, failed, { code: 'CANNOT_COPY_ROOT', message: '不能复制根目录' })) {
      try {
        const entry = await this.provider.stat(p)
        if (entry.type === 'folder' && (destPath === entry.path || destPath.startsWith(entry.path + '/'))) {
          throw new FsError(400, 'INVALID_MOVE', '不能把文件夹复制到它自己或其子文件夹中')
        }
        const st = this.index.subtreeStats(this.userId, entry.path)
        const size = st.count ? st.size : entry.size
        if ((st.count || 1) > this.copyMaxEntries) throw new FsError(413, 'TOO_MANY_ITEMS', `一次最多复制 ${this.copyMaxEntries} 个条目，请分批操作`)
        this.assertQuota(bytes + size) // 已用 + 回收站 + 进行中上传 + 本次已复制 + 这一项
        const e = await this.provider.copy(entry.path, destPath, { maxEntries: this.copyMaxEntries })
        this.index.copySubtree(this.userId, entry.path, e)
        bytes += size
        copied.push({ from: entry.path, to: e.path, renamed: e.name !== entry.name })
      } catch (e) {
        failed.push({ path: p, code: e.code || 'ERROR', message: e instanceof FsError ? e.message : '复制失败' })
        if (!(e instanceof FsError)) console.error(e)
      }
    }
    return { copied, failed }
  }

  // ---------- 打包下载 ----------
  /**
   * 生成打包计划（只读索引，不碰磁盘上的文件内容）：要打包的文件、需要保留的空文件夹、总大小。
   * 多个选中项重名时（如来自搜索结果的不同文件夹）自动加 " (1)"，保证压缩包内路径唯一。
   */
  async planZip(paths) {
    const failed = []
    const top = this._topLevel(paths, failed, { code: 'CANNOT_ZIP_ROOT', message: '请选择具体的文件或文件夹' })
    const used = new Set()
    const uniq = (name, isDir) => {
      let n = name
      for (let i = 1; used.has(n.toLowerCase()); i++) n = isDir ? `${name} (${i})` : withSuffix(name, i)
      used.add(n.toLowerCase())
      return n
    }
    const files = []
    const emptyDirs = []
    let totalSize = 0
    const names = []
    for (const p of top) {
      try {
        const entry = await this.provider.stat(p)
        const topName = uniq(entry.name, entry.type === 'folder')
        names.push(entry.name)
        if (entry.type === 'file') {
          files.push({ path: entry.path, zipPath: topName, size: entry.size, mtime: entry.mtime, ext: entry.ext })
          totalSize += entry.size
        } else {
          const limit = this.zipMaxFiles * 2 + 1
          const rows = this.index.subtreeRows(this.userId, entry.path, limit)
          if (rows.length >= limit) throw new FsError(413, 'TOO_MANY_FILES', `一次最多打包 ${this.zipMaxFiles} 个文件，请分批下载`)
          if (!rows.length) emptyDirs.push(topName)
          const parents = new Set(rows.map((r) => r.parent))
          for (const r of rows) {
            const zipPath = topName + r.path.slice(entry.path.length)
            if (r.type === 'file') {
              files.push({ path: r.path, zipPath, size: r.size, mtime: r.mtime, ext: r.ext })
              totalSize += r.size
            } else if (!parents.has(r.path)) emptyDirs.push(zipPath) // 只需要为空文件夹单独写目录条目
          }
        }
        if (files.length > this.zipMaxFiles) throw new FsError(413, 'TOO_MANY_FILES', `一次最多打包 ${this.zipMaxFiles} 个文件，请分批下载`)
      } catch (e) {
        if (e.code === 'TOO_MANY_FILES') throw e // 数量超限：整个请求失败，而不是悄悄少打包几项
        failed.push({ path: p, code: e.code || 'ERROR', message: e instanceof FsError ? e.message : '无法打包' })
        if (!(e instanceof FsError)) console.error(e)
      }
    }
    if (!files.length && !emptyDirs.length) throw new FsError(400, failed[0]?.code || 'NOTHING_TO_ZIP', failed[0]?.message || '没有可打包的内容')
    if (this.zipMaxBytes && totalSize > this.zipMaxBytes) throw new FsError(413, 'ZIP_TOO_LARGE', `打包内容超过 ${this.zipMaxBytes} 字节的上限，请分批下载`)
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-')
    const filename = names.length === 1 ? `${names[0]}.zip` : `下载内容-${stamp}.zip`
    return { files, emptyDirs, count: files.length, totalSize, failed, filename }
  }

  listTrash(opts) {
    return this.index.listTrash(this.userId, opts)
  }

  async restoreTrash(ids) {
    const restored = []
    const failed = []
    for (const id of ids) {
      try {
        const t = typeof id === 'string' ? this.index.getTrash(this.userId, id) : null
        if (!t) throw new FsError(404, 'NOT_FOUND', '回收站中没有这个项目')
        const parent = toVirtual(splitPath(t.original_path).slice(0, -1))
        for (const created of await this.provider.mkdirp(parent)) this.index.upsert(this.userId, created) // 原位置的上级文件夹已不存在时重建
        const entry = await this.provider.restoreFromTrash(id, parent, t.name)
        this.index.restoreFromTrash(this.userId, id, entry)
        restored.push({ id, path: entry.path })
      } catch (e) {
        failed.push({ id, code: e.code || 'ERROR', message: e instanceof FsError ? e.message : '还原失败' })
        if (!(e instanceof FsError)) console.error(e)
      }
    }
    return { restored, failed }
  }

  async purgeTrash(ids) {
    const purged = []
    for (const id of ids) {
      if (typeof id !== 'string' || !this.index.getTrash(this.userId, id)) continue
      await this.provider.purgeTrash(id)
      this.index.deleteTrash(id)
      purged.push(id)
    }
    return { purged }
  }

  emptyTrash() {
    return this.purgeTrash(this.index.allTrashIds(this.userId))
  }

  // ---------- 索引维护 ----------
  /** 以磁盘为准重建索引（外部直接改动了存储、升级迁移、索引损坏时使用） */
  async reindex() {
    const entries = []
    for await (const e of this.provider.walk()) entries.push(e) // 先收集再入库：SQLite 事务内不能 await
    this.index.replaceAll(this.userId, entries)
    return { indexed: entries.length }
  }
}

function withSuffix(name, i) {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? `${name.slice(0, dot)} (${i})${name.slice(dot)}` : `${name} (${i})`
}
