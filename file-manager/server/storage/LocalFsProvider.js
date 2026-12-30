import fs from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { StorageProvider } from './StorageProvider.js'
import { FsError, splitPath, toVirtual, validateName, validateFileName, extOf } from '../security.js'
import { categoryOf, previewKindOf } from '../fileTypes.js'

const isInside = (root, p) => p === root || p.startsWith(root + path.sep)
const MAX_DEPTH = 64

/** 本地磁盘实现：所有数据位于 root 目录下 */
export class LocalFsProvider extends StorageProvider {
  constructor({ root }) {
    super()
    this.root = path.resolve(root)
    this.realRoot = null
    this._scopes = new Map()
  }

  get name() {
    return 'local'
  }

  async init() {
    await fs.mkdir(this.root, { recursive: true })
    this.realRoot = await fs.realpath(this.root)
  }

  /** 每个用户一个独立子目录 <root>/users/<id>；作用域 Provider 的“根”就是这个目录 */
  async forUser(userId) {
    if (!Number.isSafeInteger(userId) || userId < 1) throw new FsError(400, 'INVALID_USER', '无效的用户')
    let scope = this._scopes.get(userId)
    if (!scope) {
      scope = new LocalFsProvider({ root: path.join(this.realRoot, 'users', String(userId)) })
      await scope.init()
      await scope.sweepTemp().catch(() => {}) // 重启后第一次访问时顺手清理上次崩溃的残留
      this._scopes.set(userId, scope)
    }
    return scope
  }

  /** v1 → v2 升级：把存储根目录下遗留的文件整体移入某个用户的作用域 */
  async adoptLegacy(userId) {
    const scope = await this.forUser(userId)
    let moved = 0
    for (const n of await fs.readdir(this.realRoot)) {
      if (n === 'users') continue
      await fs.rename(path.join(this.realRoot, n), path.join(scope.realRoot, n))
      moved++
    }
    return moved
  }

  // ---------- 路径安全 ----------
  /** 虚拟路径 → 绝对路径。段已逐一校验（无 ..、无分隔符），再用 realpath 防符号链接逃逸 */
  async _resolve(vpath) {
    const segs = splitPath(vpath)
    const abs = path.join(this.realRoot, ...segs)
    if (!isInside(this.realRoot, abs)) throw new FsError(403, 'PATH_TRAVERSAL', '非法路径')
    await this._assertReal(abs)
    return { segs, abs }
  }

  async _assertReal(abs) {
    let p = abs
    for (;;) {
      try {
        const real = await fs.realpath(p)
        if (!isInside(this.realRoot, real)) throw new FsError(403, 'PATH_TRAVERSAL', '非法路径')
        return
      } catch (e) {
        if (e instanceof FsError) throw e
        if (e.code !== 'ENOENT') throw e
        const parent = path.dirname(p)
        if (parent === p) return
        p = parent
      }
    }
  }

  _entry(segs, st) {
    const isDir = st.isDirectory()
    const name = segs[segs.length - 1] ?? ''
    const ext = isDir ? '' : extOf(name)
    return {
      name,
      path: toVirtual(segs),
      parent: toVirtual(segs.slice(0, -1)),
      type: isDir ? 'folder' : 'file',
      size: isDir ? 0 : st.size,
      mtime: st.mtimeMs,
      ext,
      category: isDir ? 'folder' : categoryOf(ext),
      preview: isDir ? null : previewKindOf(ext)
    }
  }

  async _lstat(abs) {
    try {
      return await fs.lstat(abs)
    } catch (e) {
      if (e.code === 'ENOENT' || e.code === 'ENOTDIR') throw new FsError(404, 'NOT_FOUND', '文件或文件夹不存在')
      throw e
    }
  }

  // ---------- 接口实现 ----------
  async stat(vpath) {
    const { segs, abs } = await this._resolve(vpath)
    const st = await this._lstat(abs)
    if (st.isSymbolicLink()) throw new FsError(404, 'NOT_FOUND', '文件或文件夹不存在')
    return this._entry(segs, st)
  }

  async mkdir(parentPath, name) {
    const n = validateName(name)
    const { segs: pSegs, abs: pAbs } = await this._resolve(parentPath)
    const pst = await this._lstat(pAbs)
    if (!pst.isDirectory()) throw new FsError(400, 'NOT_A_FOLDER', '父路径不是文件夹')
    const abs = path.join(pAbs, n)
    try {
      await fs.mkdir(abs)
    } catch (e) {
      if (e.code === 'EEXIST') throw new FsError(409, 'ALREADY_EXISTS', `“${n}”已存在`)
      throw e
    }
    return this._entry([...pSegs, n], await fs.lstat(abs))
  }

  async mkdirp(vpath) {
    const segs = splitPath(vpath)
    const created = []
    let cur = []
    for (const seg of segs) {
      cur = [...cur, seg]
      const abs = path.join(this.realRoot, ...cur)
      await this._assertReal(abs)
      try {
        await fs.mkdir(abs)
        created.push(this._entry(cur, await fs.lstat(abs)))
      } catch (e) {
        if (e.code !== 'EEXIST') throw e
        const st = await fs.lstat(abs)
        if (!st.isDirectory()) throw new FsError(409, 'ALREADY_EXISTS', `“${seg}”已存在且不是文件夹`)
      }
    }
    return created
  }

  // ---------- 回收站：移动到 <root>/.trash/<id>（点开头目录对用户不可见、也无法通过路径访问） ----------
  _trashPath(id) {
    if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) throw new FsError(400, 'INVALID_TRASH_ID', '无效的回收站 ID')
    return path.join(this.realRoot, '.trash', id)
  }

  async moveToTrash(vpath, id) {
    const dst = this._trashPath(id)
    const { segs, abs } = await this._resolve(vpath)
    if (segs.length === 0) throw new FsError(403, 'CANNOT_DELETE_ROOT', '不能删除根目录')
    await this._lstat(abs)
    await fs.mkdir(path.dirname(dst), { recursive: true })
    await fs.rename(abs, dst)
  }

  async restoreFromTrash(id, parentPath, name) {
    const src = this._trashPath(id)
    const n = validateName(name)
    const { segs: pSegs, abs: pAbs } = await this._resolve(parentPath)
    const st = await this._lstat(src)
    const candidate = await this._place(src, pAbs, n, st.isDirectory())
    return this._entry([...pSegs, candidate], await fs.lstat(path.join(pAbs, candidate)))
  }

  /**
   * 把 src（同一文件系统内的文件/目录）“独占式”放进 destDirAbs，同名自动改为 "name (1)"，返回最终名称。
   * 文件：硬链接 = 独占创建（已存在则 EEXIST，绝不覆盖），成功后删除源；目录：先 mkdir 占位再 rename。
   * 移动、复制、还原都走这里，所以即使有并发的同名写入也不会互相覆盖。
   */
  async _place(src, destDirAbs, name, isDir) {
    for (let i = 0; i < 1000; i++) {
      const candidate = i === 0 ? name : withSuffix(name, i)
      const dest = path.join(destDirAbs, candidate)
      if (isDir) {
        try {
          await fs.mkdir(dest)
        } catch (e) {
          if (e.code === 'EEXIST') continue
          throw e
        }
        try {
          await fs.rename(src, dest)
        } catch (e) {
          await fs.rmdir(dest).catch(() => {}) // Windows 不允许 rename 覆盖已存在目录：先移除占位再 rename
          if (!['EPERM', 'EEXIST', 'ENOTEMPTY', 'EACCES'].includes(e.code)) throw e
          await fs.rename(src, dest)
        }
      } else {
        try {
          await fs.link(src, dest)
        } catch (e) {
          if (e.code === 'EEXIST') continue
          if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EMLINK', 'EXDEV'].includes(e.code)) throw e
          try {
            await fs.copyFile(src, dest, fs.constants.COPYFILE_EXCL) // 不支持硬链接的文件系统：独占复制
          } catch (e2) {
            if (e2.code === 'EEXIST') continue
            throw e2
          }
        }
        await fs.unlink(src)
      }
      return candidate
    }
    throw new FsError(409, 'ALREADY_EXISTS', '同名项目过多')
  }

  async _srcAndDest(vpath, destDirPath, rootMsg) {
    const { segs, abs } = await this._resolve(vpath)
    if (!segs.length) throw new FsError(403, 'CANNOT_MODIFY_ROOT', rootMsg)
    const st = await this._lstat(abs)
    if (st.isSymbolicLink()) throw new FsError(404, 'NOT_FOUND', '文件或文件夹不存在')
    const { segs: dSegs, abs: dAbs } = await this._resolve(destDirPath)
    const dst = await this._lstat(dAbs)
    if (!dst.isDirectory()) throw new FsError(400, 'NOT_A_FOLDER', '目标不是文件夹')
    return { segs, abs, st, dSegs, dAbs }
  }

  async move(vpath, destDirPath) {
    const { segs, abs, st, dSegs, dAbs } = await this._srcAndDest(vpath, destDirPath, '不能移动根目录')
    if (st.isDirectory() && isInside(abs, dAbs)) throw new FsError(400, 'INVALID_MOVE', '不能把文件夹移动到它自己或其子文件夹中')
    if (path.dirname(abs) === dAbs) return this._entry(segs, st) // 已在目标文件夹
    const candidate = await this._place(abs, dAbs, segs[segs.length - 1], st.isDirectory())
    return this._entry([...dSegs, candidate], await fs.lstat(path.join(dAbs, candidate)))
  }

  /**
   * 复制：先复制到用户根目录下的隐藏暂存目录（.tmp），完整成功后再“独占式”放到最终名称，
   * 中途失败（磁盘满、文件数超限、被取消…）会清理临时目录，不会留下半成品。
   * 只复制普通文件与文件夹：符号链接、隐藏项、名称非法的外部文件一律跳过；保留修改时间；
   * 优先使用 reflink（COPYFILE_FICLONE，文件系统支持时瞬间完成且不占额外空间），否则普通复制。
   */
  async copy(vpath, destDirPath, { maxEntries = 50000 } = {}) {
    const { segs, abs, st, dSegs, dAbs } = await this._srcAndDest(vpath, destDirPath, '不能复制根目录')
    if (st.isDirectory() && isInside(abs, dAbs)) throw new FsError(400, 'INVALID_MOVE', '不能把文件夹复制到它自己或其子文件夹中')
    // 暂存目录集中放在 <用户根>/.tmp/（与目标同一文件系统，因此后面的硬链接/rename 依旧有效）；崩溃后的残留由 sweepTemp 清理
    const tmpRoot = path.join(this.realRoot, '.tmp')
    await fs.mkdir(tmpRoot, { recursive: true })
    const tmp = path.join(tmpRoot, crypto.randomUUID())
    let count = 0
    const copyTree = async (from, to, depth) => {
      const s = await fs.lstat(from)
      if (s.isSymbolicLink()) return
      if (s.isDirectory()) {
        if (depth > MAX_DEPTH) throw new FsError(400, 'TOO_DEEP', '文件夹层级过深')
        await fs.mkdir(to)
        for (const d of await fs.readdir(from, { withFileTypes: true })) {
          if (d.name.startsWith('.') || d.isSymbolicLink()) continue
          try {
            validateName(d.name)
          } catch {
            continue
          }
          await copyTree(path.join(from, d.name), path.join(to, d.name), depth + 1)
        }
        await fs.utimes(to, s.atime, s.mtime) // 写完子项之后再恢复目录时间
      } else if (s.isFile()) {
        if (++count > maxEntries) throw new FsError(413, 'TOO_MANY_ITEMS', `一次最多复制 ${maxEntries} 个文件`)
        await fs.copyFile(from, to, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE)
        await fs.utimes(to, s.atime, s.mtime)
      }
    }
    try {
      await copyTree(abs, tmp, 0)
      const candidate = await this._place(tmp, dAbs, segs[segs.length - 1], st.isDirectory())
      return this._entry([...dSegs, candidate], await fs.lstat(path.join(dAbs, candidate)))
    } catch (e) {
      await fs.rm(tmp, { recursive: true, force: true }).catch(() => {})
      throw e
    }
  }

  /** 清理超过 maxAgeMs 未更新的暂存目录（复制中途进程崩溃留下的残留）。默认 24 小时，避免误删仍在进行的超大文件复制 */
  async sweepTemp(maxAgeMs = 24 * 60 * 60 * 1000) {
    let removed = 0
    if (this._scopes.size) for (const sc of this._scopes.values()) removed += await sc.sweepTemp(maxAgeMs) // 根 Provider：逐个用户作用域清理
    const dir = path.join(this.realRoot, '.tmp')
    let names = []
    try {
      names = await fs.readdir(dir)
    } catch {
      return removed
    }
    for (const name of names) {
      const p = path.join(dir, name)
      const st = await fs.lstat(p).catch(() => null)
      if (st && Date.now() - st.mtimeMs > maxAgeMs) {
        await fs.rm(p, { recursive: true, force: true }).catch(() => {})
        removed++
      }
    }
    return removed
  }

  async purgeTrash(id) {
    await fs.rm(this._trashPath(id), { recursive: true, force: true })
  }

  async rename(vpath, newName) {
    const { segs, abs } = await this._resolve(vpath)
    if (segs.length === 0) throw new FsError(403, 'CANNOT_RENAME_ROOT', '不能重命名根目录')
    const st = await this._lstat(abs)
    const n = st.isDirectory() ? validateName(newName) : validateFileName(newName)
    const old = segs[segs.length - 1]
    const newSegs = [...segs.slice(0, -1), n]
    const newAbs = path.join(path.dirname(abs), n)
    if (n !== old) {
      // 仅大小写不同的重命名（大小写不敏感文件系统）不做存在性检查
      if (n.toLowerCase() !== old.toLowerCase()) {
        const exists = await fs.lstat(newAbs).then(() => true, () => false)
        if (exists) throw new FsError(409, 'ALREADY_EXISTS', `“${n}”已存在`)
      }
      await fs.rename(abs, newAbs)
    }
    return this._entry(newSegs, await fs.lstat(newAbs))
  }

  openRead(vpath, range = {}) {
    // 同步返回流，路径安全在 stat() 中已校验过；这里再做一次词法校验
    const segs = splitPath(vpath)
    const abs = path.join(this.realRoot, ...segs)
    if (!isInside(this.realRoot, abs)) throw new FsError(403, 'PATH_TRAVERSAL', '非法路径')
    return createReadStream(abs, range.start != null ? { start: range.start, end: range.end } : undefined)
  }

  async put(dirPath, name, srcPath) {
    const n = validateFileName(name)
    const { segs: dSegs, abs: dAbs } = await this._resolve(dirPath)
    const dst = await this._lstat(dAbs)
    if (!dst.isDirectory()) throw new FsError(400, 'NOT_A_FOLDER', '目标不是文件夹')

    // 用硬链接“创建即独占”，天然避免同名覆盖的竞态；跨设备时退化为先复制到目标目录的临时文件
    let source = srcPath
    let tmp = null
    try {
      for (let i = 0; i < 1000; i++) {
        const candidate = i === 0 ? n : withSuffix(n, i)
        try {
          await fs.link(source, path.join(dAbs, candidate))
        } catch (e) {
          if (e.code === 'EEXIST') continue
          if (!tmp && ['EXDEV', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EMLINK'].includes(e.code)) {
            tmp = path.join(dAbs, `.${crypto.randomUUID()}.part`)
            await fs.copyFile(srcPath, tmp)
            source = tmp
            i--
            continue
          }
          throw e
        }
        await fs.unlink(srcPath).catch(() => {})
            return this._entry([...dSegs, candidate], await fs.lstat(path.join(dAbs, candidate)))
      }
      throw new FsError(409, 'ALREADY_EXISTS', '同名文件过多')
    } finally {
      if (tmp) await fs.unlink(tmp).catch(() => {})
    }
  }

  async *walk() {
    const stack = [{ segs: [], abs: this.realRoot, depth: 0 }]
    while (stack.length) {
      const { segs, abs, depth } = stack.pop()
      let dirents
      try {
        dirents = await fs.readdir(abs, { withFileTypes: true })
      } catch {
        continue
      }
      for (const d of dirents) {
        if (d.name.startsWith('.') || d.isSymbolicLink()) continue
        const childAbs = path.join(abs, d.name)
        const childSegs = [...segs, d.name]
        let st
        try {
          validateName(d.name)
          st = await fs.lstat(childAbs)
        } catch {
          continue
        }
        if (st.isDirectory()) {
          yield this._entry(childSegs, st)
          if (depth < MAX_DEPTH) stack.push({ segs: childSegs, abs: childAbs, depth: depth + 1 })
        } else if (st.isFile()) {
          yield this._entry(childSegs, st)
        }
      }
    }
  }
}

function withSuffix(name, i) {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? `${name.slice(0, dot)} (${i})${name.slice(dot)}` : `${name} (${i})`
}
