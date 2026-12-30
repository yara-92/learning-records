import { tx } from './db.js'

const COLS = 'path, parent, name, type, size, mtime, ext, category, preview'
const SORT_COL = { name: 'name_lower', size: 'size', mtime: 'mtime' }

const toEntry = (r) => ({
  name: r.name,
  path: r.path,
  parent: r.parent,
  type: r.type,
  size: r.size,
  mtime: r.mtime,
  ext: r.ext,
  category: r.category,
  preview: r.preview ?? null
})

// path 的子树 = path 本身 + 以 "path/" 为前缀的全部行。用区间比较（'/' 的下一个字符是 '0'）可以走主键索引，且不用转义 LIKE
const subtree = (p) => [p + '/', p + '0']

function orderBy(sortKey, sortDir) {
  const col = SORT_COL[sortKey] || 'name_lower'
  const dir = sortDir === 'desc' ? 'DESC' : 'ASC'
  return `ORDER BY CASE type WHEN 'folder' THEN 0 ELSE 1 END, ${col} ${dir}, name_lower ASC, path ASC` // 文件夹始终在前
}

const escapeLike = (s) => s.replace(/[\\%_]/g, '\\$&')

/** 元数据索引：所有读（列表/搜索/统计）都走这里；写入由 FileService 在存储操作成功后同步 */
export class MetaIndex {
  constructor(db) {
    this.db = db
    this._cache = new Map()
  }

  _p(sql) {
    let st = this._cache.get(sql)
    if (!st) this._cache.set(sql, (st = this.db.prepare(sql)))
    return st
  }

  // ---------- entries ----------
  get(userId, path) {
    const r = this._p(`SELECT ${COLS} FROM entries WHERE user_id = ? AND path = ?`).get(userId, path)
    return r ? toEntry(r) : null
  }

  upsert(userId, e) {
    this._p(
      `INSERT OR REPLACE INTO entries (user_id, ${COLS.replace(/ /g, '')}, name_lower)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(userId, e.path, e.parent, e.name, e.type, e.size, Math.round(e.mtime), e.ext, e.category, e.preview ?? null, e.name.toLowerCase())
  }

  list(userId, parent, { sortKey, sortDir, offset = 0, limit = 100, type } = {}) {
    // type: 只看文件夹（目标文件夹选择器使用）
    const typeCond = type === 'folder' || type === 'file' ? ' AND type = ?' : ''
    const params = typeCond ? [userId, parent, type] : [userId, parent]
    const total = this._p(`SELECT COUNT(*) AS c FROM entries WHERE user_id = ? AND parent = ?${typeCond}`).get(...params).c
    const rows = this._p(
      `SELECT ${COLS} FROM entries WHERE user_id = ? AND parent = ?${typeCond} ${orderBy(sortKey, sortDir)} LIMIT ? OFFSET ?`
    ).all(...params, limit, offset)
    return { entries: rows.map(toEntry), total, offset, limit, hasMore: offset + rows.length < total }
  }

  search(userId, { q = '', category = '', sortKey, sortDir, offset = 0, limit = 100 } = {}) {
    const where = ['user_id = ?']
    const params = [userId]
    if (category) {
      where.push("type = 'file' AND category = ?")
      params.push(category)
    }
    if (q) {
      where.push("name_lower LIKE ? ESCAPE '\\'")
      params.push(`%${escapeLike(q.toLowerCase())}%`)
    }
    const w = where.join(' AND ')
    const total = this._p(`SELECT COUNT(*) AS c FROM entries WHERE ${w}`).get(...params).c
    const rows = this._p(`SELECT ${COLS} FROM entries WHERE ${w} ${orderBy(sortKey, sortDir)} LIMIT ? OFFSET ?`).all(...params, limit, offset)
    return { entries: rows.map(toEntry), total, offset, limit, hasMore: offset + rows.length < total }
  }

  /** 重命名：整棵子树的 path/parent 前缀一次 UPDATE 改完 */
  rename(userId, oldPath, entry) {
    tx(this.db, () => {
      const [lo, hi] = subtree(oldPath)
      const [nlo, nhi] = subtree(entry.path)
      this._p('DELETE FROM entries WHERE user_id = ? AND (path = ? OR (path >= ? AND path < ?))').run(userId, entry.path, nlo, nhi) // 清理可能的陈旧行
      this._p(
        `UPDATE entries SET path = ? || substr(path, length(?) + 1), parent = ? || substr(parent, length(?) + 1)
         WHERE user_id = ? AND path >= ? AND path < ?`
      ).run(entry.path, oldPath, entry.path, oldPath, userId, lo, hi)
      this._p('DELETE FROM entries WHERE user_id = ? AND path = ?').run(userId, oldPath)
      this.upsert(userId, entry)
    })
  }

  /** 复制：把 srcPath 的整棵子树按新前缀复制一份（根条目用 provider 返回的真实 Entry，后代行直接换前缀） */
  copySubtree(userId, srcPath, entry) {
    tx(this.db, () => {
      const [lo, hi] = subtree(srcPath)
      const [nlo, nhi] = subtree(entry.path)
      this._p('DELETE FROM entries WHERE user_id = ? AND (path = ? OR (path >= ? AND path < ?))').run(userId, entry.path, nlo, nhi) // 清理可能的陈旧行
      this._p(
        `INSERT OR REPLACE INTO entries (user_id, path, parent, name, name_lower, type, size, mtime, ext, category, preview)
         SELECT user_id, ? || substr(path, length(?) + 1), ? || substr(parent, length(?) + 1), name, name_lower, type, size, mtime, ext, category, preview
         FROM entries WHERE user_id = ? AND path >= ? AND path < ?`
      ).run(entry.path, srcPath, entry.path, srcPath, userId, lo, hi)
      this.upsert(userId, entry)
    })
  }

  /** 子树统计（含自身）：条目数与文件总字节数 */
  subtreeStats(userId, path) {
    const [lo, hi] = subtree(path)
    const r = this._p(
      `SELECT COUNT(*) AS c, COALESCE(SUM(CASE WHEN type = 'file' THEN size ELSE 0 END), 0) AS s FROM entries
       WHERE user_id = ? AND (path = ? OR (path >= ? AND path < ?))`
    ).get(userId, path, lo, hi)
    return { count: r.c, size: r.s }
  }

  /** 子树内的全部后代（不含自身），按路径排序，用于打包下载 */
  subtreeRows(userId, path, limit) {
    const [lo, hi] = subtree(path)
    return this._p(
      'SELECT path, parent, type, size, mtime, ext FROM entries WHERE user_id = ? AND path >= ? AND path < ? ORDER BY path LIMIT ?'
    ).all(userId, lo, hi, limit)
  }

  /** 全量重建（磁盘为准）。调用方需先把条目收集到内存，因为事务内不能 await */
  replaceAll(userId, entries) {
    tx(this.db, () => {
      this._p('DELETE FROM entries WHERE user_id = ?').run(userId)
      for (const e of entries) this.upsert(userId, e)
    })
  }

  usage(userId) {
    const byCategory = {}
    let filesSize = 0
    let fileCount = 0
    for (const r of this._p(
      "SELECT category, COUNT(*) AS c, COALESCE(SUM(size), 0) AS s FROM entries WHERE user_id = ? AND type = 'file' GROUP BY category"
    ).all(userId)) {
      byCategory[r.category] = { count: r.c, size: r.s }
      filesSize += r.s
      fileCount += r.c
    }
    const folderCount = this._p("SELECT COUNT(*) AS c FROM entries WHERE user_id = ? AND type = 'folder'").get(userId).c
    const t = this._p('SELECT COUNT(*) AS c, COALESCE(SUM(size), 0) AS s FROM trash WHERE user_id = ?').get(userId)
    return { filesSize, fileCount, folderCount, byCategory, trashCount: t.c, trashSize: t.s }
  }

  // ---------- 回收站 ----------
  /** 把 entry 及其子树从 entries 搬进 trash / trash_entries */
  moveToTrash(userId, entry, id, now, expiresAt) {
    tx(this.db, () => {
      const [lo, hi] = subtree(entry.path)
      const where = 'user_id = ? AND (path = ? OR (path >= ? AND path < ?))'
      const agg = this._p(
        `SELECT COUNT(*) AS c, COALESCE(SUM(CASE WHEN type = 'file' THEN size ELSE 0 END), 0) AS s FROM entries WHERE ${where}`
      ).get(userId, entry.path, lo, hi)
      const indexed = agg.c > 0
      // 先写父行（trash_entries 外键引用它）
      this._p(
        `INSERT INTO trash (id, user_id, name, original_path, type, ext, category, size, item_count, deleted_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(id, userId, entry.name, entry.path, entry.type, entry.ext, entry.category, indexed ? agg.s : entry.size, indexed ? agg.c : 1, now, expiresAt)
      if (indexed) {
        this._p(
          `INSERT INTO trash_entries (trash_id, rel, name, name_lower, type, size, mtime, ext, category, preview)
           SELECT ?, substr(path, length(?) + 1), name, name_lower, type, size, mtime, ext, category, preview
           FROM entries WHERE ${where}`
        ).run(id, entry.path, userId, entry.path, lo, hi)
        this._p(`DELETE FROM entries WHERE ${where}`).run(userId, entry.path, lo, hi)
      } else {
        // 索引里没有这个条目（与磁盘不同步）：用磁盘上的信息兜底
        this._p(
          `INSERT INTO trash_entries (trash_id, rel, name, name_lower, type, size, mtime, ext, category, preview)
           VALUES (?, '', ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(id, entry.name, entry.name.toLowerCase(), entry.type, entry.size, Math.round(entry.mtime), entry.ext, entry.category, entry.preview ?? null)
      }
    })
  }

  getTrash(userId, id) {
    return this._p('SELECT * FROM trash WHERE id = ? AND user_id = ?').get(id, userId) || null
  }

  listTrash(userId, { offset = 0, limit = 100 } = {}) {
    const total = this._p('SELECT COUNT(*) AS c FROM trash WHERE user_id = ?').get(userId).c
    const rows = this._p('SELECT * FROM trash WHERE user_id = ? ORDER BY deleted_at DESC, id LIMIT ? OFFSET ?').all(userId, limit, offset)
    return {
      items: rows.map((r) => ({
        id: r.id,
        name: r.name,
        originalPath: r.original_path,
        parent: r.original_path.slice(0, r.original_path.lastIndexOf('/')) || '/',
        type: r.type,
        ext: r.ext,
        category: r.category,
        size: r.size,
        itemCount: r.item_count,
        deletedAt: r.deleted_at,
        expiresAt: r.expires_at
      })),
      total,
      offset,
      limit,
      hasMore: offset + rows.length < total
    }
  }

  allTrashIds(userId) {
    return this._p('SELECT id FROM trash WHERE user_id = ?').all(userId).map((r) => r.id)
  }

  expiredTrash(now) {
    return this._p('SELECT id, user_id FROM trash WHERE expires_at < ?').all(now)
  }

  deleteTrash(id) {
    this._p('DELETE FROM trash WHERE id = ?').run(id) // trash_entries 级联删除
  }

  /** 还原：把快照按最终路径写回 entries（root 行使用最终名称，应对同名冲突后的自动改名） */
  restoreFromTrash(userId, id, finalEntry) {
    tx(this.db, () => {
      this._p(
        `INSERT OR REPLACE INTO entries (user_id, path, parent, name, name_lower, type, size, mtime, ext, category, preview)
         SELECT ?, ? || rel,
                CASE WHEN rel = '' THEN ? ELSE ? || substr(rel, 1, length(rel) - length(name) - 1) END,
                CASE WHEN rel = '' THEN ? ELSE name END,
                CASE WHEN rel = '' THEN ? ELSE name_lower END,
                type, size, mtime, ext, category, preview
         FROM trash_entries WHERE trash_id = ?`
      ).run(userId, finalEntry.path, finalEntry.parent, finalEntry.path, finalEntry.name, finalEntry.name.toLowerCase(), id)
      this._p('DELETE FROM trash WHERE id = ?').run(id)
    })
  }

  // ---------- 上传预占 ----------
  reserveUpload(userId, id, size, now) {
    this._p('INSERT OR REPLACE INTO uploads (id, user_id, size, updated_at) VALUES (?, ?, ?, ?)').run(id, userId, size, now)
  }
  releaseUpload(id) {
    this._p('DELETE FROM uploads WHERE id = ?').run(id)
  }
  reservedUploads(userId, excludeId, since) {
    return this._p('SELECT COALESCE(SUM(size), 0) AS s FROM uploads WHERE user_id = ? AND id != ? AND updated_at >= ?').get(userId, excludeId, since).s
  }
  gcUploads(before) {
    this._p('DELETE FROM uploads WHERE updated_at < ?').run(before)
  }
}
