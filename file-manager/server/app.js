import fsSync from 'node:fs'
import path from 'node:path'
import express from 'express'
import yazl from 'yazl'
import { FsError, BLOCKED_EXTENSIONS } from './security.js'
import { CATEGORIES, previewMimeOf } from './fileTypes.js'
import { ROOT_DIR } from './config.js'
import { safeEqual } from './auth.js'

const COOKIE = 'fm_sid'
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next)
// 只接受字符串参数，忽略 ?path[]=a 这类数组/对象注入
const qs = (req, k) => (typeof req.query[k] === 'string' ? req.query[k] : undefined)

function parseCookies(header = '') {
  const out = {}
  for (const part of header.split(';')) {
    const i = part.indexOf('=')
    if (i < 0) continue
    try {
      out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim())
    } catch {
      /* 忽略损坏的 cookie */
    }
  }
  return out
}

export function createApp(ctx) {
  const { config, auth, uploads } = ctx
  const app = express()
  app.disable('x-powered-by')
  app.set('trust proxy', config.trustProxy)
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'same-origin')
    next()
  })
  const json = express.json({ limit: '100kb' })
  const api = express.Router()
  app.use('/api', api)

  // ---------- 通用：Origin 校验（对写操作）+ 登录态 ----------
  api.use((req, res, next) => {
    if (!SAFE_METHODS.has(req.method)) {
      const origin = req.get('origin')
      if (origin) {
        let host = null
        try {
          host = new URL(origin).host
        } catch {
          /* 非法 Origin */
        }
        if (host !== req.get('host') && !config.allowedOrigins.includes(origin)) {
          return next(new FsError(403, 'BAD_ORIGIN', '跨站请求已被拒绝'))
        }
      }
    }
    next()
  })

  const setSessionCookie = (req, res, s) =>
    res.cookie(COOKIE, s.token, {
      httpOnly: true, // JS 读不到，XSS 无法窃取会话
      sameSite: 'strict', // 跨站请求不携带，阻断 CSRF 的主要路径
      secure: config.cookieSecure || req.secure,
      path: '/',
      maxAge: s.maxAgeMs
    })
  const publicUser = (u) => ({ id: u.id, username: u.username, quotaBytes: u.quotaBytes })

  // ---------- 认证（公开） ----------
  api.get('/auth/config', (req, res) => res.json({ registrationOpen: auth.registrationOpen() }))

  api.post(
    '/auth/register',
    json,
    h(async (req, res) => {
      const { username, password } = req.body ?? {}
      const first = auth.userCount() === 0
      const user = await auth.register(username, password)
      if (first && config.adoptLegacy) {
        const n = await ctx.provider.adoptLegacy(user.id) // 升级：首个用户接管 v1 遗留文件
        if (n) console.log(`已将 ${n} 个 v1 遗留条目移交给用户 ${user.username}`)
      }
      const s = auth.createSession(user.id)
      setSessionCookie(req, res, s)
      res.status(201).json({ user: publicUser(user), csrfToken: s.csrf })
    })
  )

  api.post(
    '/auth/login',
    json,
    h(async (req, res) => {
      const { username, password } = req.body ?? {}
      const user = await auth.login(username, password, req.ip)
      const s = auth.createSession(user.id)
      setSessionCookie(req, res, s)
      res.json({ user: publicUser(user), csrfToken: s.csrf })
    })
  )

  const sessionFrom = (req) => auth.getSession(parseCookies(req.headers.cookie)[COOKIE])

  api.get('/auth/me', (req, res, next) => {
    const s = sessionFrom(req)
    if (!s) return next(new FsError(401, 'UNAUTHENTICATED', '请先登录'))
    res.json({ user: publicUser(s.user), csrfToken: s.csrf })
  })

  api.post('/auth/logout', (req, res) => {
    auth.destroySession(parseCookies(req.headers.cookie)[COOKIE])
    res.clearCookie(COOKIE, { path: '/' })
    res.status(204).end()
  })

  // ---------- 以下全部需要登录 ----------
  const requireAuth = h(async (req, res, next) => {
    const s = sessionFrom(req)
    if (!s) throw new FsError(401, 'UNAUTHENTICATED', '请先登录')
    if (!SAFE_METHODS.has(req.method) && !safeEqual(req.get('x-csrf-token') || '', s.csrf)) {
      throw new FsError(403, 'BAD_CSRF', 'CSRF 校验失败，请刷新页面后重试')
    }
    req.session = s
    req.user = s.user
    req.svc = await ctx.svcFor(s.user)
    next()
  })
  api.use(requireAuth)

  api.post(
    '/auth/password',
    json,
    h(async (req, res) => {
      const { oldPassword, newPassword } = req.body ?? {}
      await auth.changePassword(req.user.id, oldPassword, newPassword, req.session.idHash)
      res.status(204).end()
    })
  )

  api.get('/config', (req, res) =>
    res.json({
      provider: ctx.provider.name,
      maxFileSize: config.maxFileSize,
      chunkSize: config.chunkSize,
      quotaBytes: req.user.quotaBytes,
      pageSize: config.pageSize,
      trashRetentionDays: config.trashRetentionDays,
      blockedExtensions: [...BLOCKED_EXTENSIONS]
    })
  )

  // ---------- 浏览 / 搜索（分页，来自索引） ----------
  function pageParams(req) {
    const offset = Math.max(0, parseInt(qs(req, 'offset') ?? '0', 10) || 0)
    const limit = Math.min(500, Math.max(1, parseInt(qs(req, 'limit') ?? '', 10) || config.pageSize))
    const sortKey = ['name', 'size', 'mtime'].includes(qs(req, 'sort')) ? qs(req, 'sort') : 'name'
    const sortDir = qs(req, 'dir') === 'desc' ? 'desc' : 'asc'
    const type = qs(req, 'type') === 'folder' ? 'folder' : undefined // 目标文件夹选择器只需要文件夹
    return { offset, limit, sortKey, sortDir, type }
  }

  api.get('/list', h(async (req, res) => res.json(req.svc.list(qs(req, 'path') ?? '/', pageParams(req)))))

  api.get(
    '/search',
    h(async (req, res) => {
      const q = (qs(req, 'q') ?? '').trim().slice(0, 100)
      const category = qs(req, 'category') ?? ''
      if (category && !CATEGORIES.includes(category)) throw new FsError(400, 'INVALID_CATEGORY', '未知分类')
      const page = pageParams(req)
      if (!q && !category) return res.json({ entries: [], total: 0, offset: page.offset, limit: page.limit, hasMore: false })
      res.json(req.svc.search({ q, category, ...page }))
    })
  )

  api.get('/usage', h(async (req, res) => res.json(req.svc.usage())))

  api.post('/reindex', h(async (req, res) => res.json(await req.svc.reindex())))

  // ---------- 修改 ----------
  api.post(
    '/folders',
    json,
    h(async (req, res) => {
      const { path: p = '/', name } = req.body ?? {}
      res.status(201).json(await req.svc.mkdir(p, name))
    })
  )

  // 批量 mkdir -p：拖拽上传整个文件夹时，先建好目录树再上传文件
  api.post(
    '/folders/ensure',
    express.json({ limit: '256kb' }),
    h(async (req, res) => {
      const paths = req.body?.paths
      if (!Array.isArray(paths) || paths.length === 0 || paths.length > 1000 || paths.some((p) => typeof p !== 'string')) {
        throw new FsError(400, 'INVALID_BODY', 'paths 无效（1–1000 个路径字符串）')
      }
      res.json(await req.svc.ensureFolders(paths))
    })
  )

  api.post(
    '/rename',
    json,
    h(async (req, res) => {
      const { path: p, newName } = req.body ?? {}
      res.json(await req.svc.rename(p, newName))
    })
  )

  // “删除”= 移入回收站
  api.post(
    '/delete',
    json,
    h(async (req, res) => {
      const paths = req.body?.paths
      if (!Array.isArray(paths) || paths.length === 0 || paths.length > 500) throw new FsError(400, 'INVALID_BODY', 'paths 无效')
      res.json(await req.svc.trashPaths(paths))
    })
  )

  // ---------- 移动 / 复制 ----------
  const pathsOf = (req) => {
    const paths = req.body?.paths
    if (!Array.isArray(paths) || paths.length === 0 || paths.length > 500 || paths.some((p) => typeof p !== 'string')) {
      throw new FsError(400, 'INVALID_BODY', 'paths 无效（1–500 个路径字符串）')
    }
    return paths
  }
  api.post('/move', json, h(async (req, res) => res.json(await req.svc.moveMany(pathsOf(req), req.body?.dest))))
  api.post('/copy', json, h(async (req, res) => res.json(await req.svc.copyMany(pathsOf(req), req.body?.dest))))

  // ---------- 多选打包下载（流式 ZIP：不落盘、不占内存，支持文件夹与超大文件）----------
  // 1) POST /zip（带 CSRF）提交路径 → 返回票据与统计；2) GET /zip/:ticket 由浏览器原生下载
  api.post(
    '/zip',
    express.json({ limit: '256kb' }),
    h(async (req, res) => {
      const paths = req.body?.paths
      if (!Array.isArray(paths) || paths.length === 0 || paths.length > 1000 || paths.some((p) => typeof p !== 'string')) {
        throw new FsError(400, 'INVALID_BODY', 'paths 无效（1–1000 个路径字符串）')
      }
      const plan = await req.svc.planZip(paths)
      const ticket = ctx.tickets.create(req.user.id, plan)
      res.json({ ticket, filename: plan.filename, count: plan.count, totalSize: plan.totalSize, emptyDirs: plan.emptyDirs.length, failed: plan.failed })
    })
  )

  // 已经压缩过的格式用“存储”模式，省 CPU 也不会变大
  const STORE_EXT = new Set('jpg jpeg png gif webp avif heic mp4 m4v mov mkv webm mp3 aac m4a ogg opus flac zip rar 7z gz tgz bz2 xz docx xlsx pptx epub'.split(' '))

  api.get(
    '/zip/:ticket',
    h(async (req, res) => {
      const plan = ctx.tickets.get(req.user.id, req.params.ticket)
      if (!plan) throw new FsError(404, 'TICKET_EXPIRED', '下载链接已失效，请重新打包')
      // 开始前重新读取每个文件的最新大小：期间被删除的文件跳过；yazl 会核对声明的大小与实际字节数，
      // 因此“打包过程中文件被改动”会让下载失败，而不是悄悄生成损坏的压缩包
      const files = []
      for (const f of plan.files) {
        try {
          const e = await req.svc.stat(f.path)
          if (e.type === 'file') files.push({ ...f, size: e.size, mtime: e.mtime })
        } catch {
          /* 打包请求之后文件被删除：跳过 */
        }
      }
      if (!files.length && !plan.emptyDirs.length) throw new FsError(404, 'NOTHING_TO_ZIP', '要打包的内容已不存在')

      const zip = new yazl.ZipFile()
      let current = null
      let finished = false
      const fail = (err) => {
        if (finished) return
        finished = true
        console.error('打包下载失败：', err.message)
        current?.destroy()
        res.destroy(err) // 直接断开连接，让浏览器把这次下载标记为失败，而不是得到一个“看似完整”的残缺 zip
      }
      zip.on('error', fail)
      for (const d of plan.emptyDirs) zip.addEmptyDirectory(d)
      for (const f of files) {
        zip.addReadStreamLazy(
          f.zipPath,
          { mtime: new Date(f.mtime), size: f.size, ...(STORE_EXT.has(f.ext) ? { compress: false } : { compressionLevel: 4 }) }, // yazl 不允许 compress:false 与 compressionLevel 同时出现
          (cb) => {
            try {
              current = req.svc.openRead(f.path)
              current.once('error', fail)
              cb(null, current)
            } catch (e) {
              cb(e)
            }
          }
        )
      }
      zip.end()
      res.status(200)
      res.setHeader('Content-Type', 'application/zip')
      res.setHeader('Content-Disposition', contentDisposition(plan.filename, 'attachment'))
      res.setHeader('Cache-Control', 'no-store')
      res.on('close', () => {
        finished = true
        current?.destroy()
        zip.outputStream.destroy() // 客户端取消下载：停止读取源文件
      })
      zip.outputStream.pipe(res)
    })
  )

  // ---------- 回收站 ----------
  const idsOf = (req) => {
    const ids = req.body?.ids
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 500 || ids.some((x) => typeof x !== 'string')) {
      throw new FsError(400, 'INVALID_BODY', 'ids 无效')
    }
    return ids
  }
  api.get('/trash', h(async (req, res) => res.json(req.svc.listTrash(pageParams(req)))))
  api.post('/trash/restore', json, h(async (req, res) => res.json(await req.svc.restoreTrash(idsOf(req)))))
  api.post('/trash/purge', json, h(async (req, res) => res.json(await req.svc.purgeTrash(idsOf(req)))))
  api.post('/trash/empty', h(async (req, res) => res.json(await req.svc.emptyTrash())))

  // ---------- 下载 / 预览（支持 Range，可断点下载、视频拖动）----------
  api.get('/files/download', h((req, res) => sendFile(req, res, { inline: false })))
  api.get('/files/preview', h((req, res) => sendFile(req, res, { inline: true })))

  async function sendFile(req, res, { inline }) {
    const entry = await req.svc.stat(qs(req, 'path') ?? '')
    if (entry.type !== 'file') throw new FsError(400, 'NOT_A_FILE', '不是文件')
    const asInline = inline && entry.preview
    const size = entry.size
    let start = 0
    let end = size - 1
    let status = 200
    const rangeHeader = req.headers.range
    if (rangeHeader && size > 0) {
      const r = parseRange(rangeHeader, size)
      if (r === null) {
        res.status(416).setHeader('Content-Range', `bytes */${size}`).end()
        return
      }
      if (r) {
        ;({ start, end } = r)
        status = 206
      }
    }
    res.status(status)
    res.setHeader('Accept-Ranges', 'bytes')
    res.setHeader('Content-Type', asInline ? previewMimeOf(entry.ext) : 'application/octet-stream')
    res.setHeader('Content-Disposition', contentDisposition(entry.name, asInline ? 'inline' : 'attachment'))
    res.setHeader('Last-Modified', new Date(entry.mtime).toUTCString())
    res.setHeader('Cache-Control', 'private, no-cache')
    // 预览响应带严格沙箱 CSP：即使用户直接打开 svg/文本也无法执行脚本（pdf 需要浏览器内置查看器，除外）
    if (asInline && entry.preview !== 'pdf') {
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox")
    }
    if (status === 206) res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`)
    res.setHeader('Content-Length', size === 0 ? 0 : end - start + 1)
    if (size === 0) return res.end()
    const stream = req.svc.openRead(entry.path, { start, end })
    stream.on('error', (e) => {
      if (!res.headersSent) res.status(500)
      res.destroy(e)
    })
    res.on('close', () => stream.destroy())
    stream.pipe(res)
  }

  // ---------- 分片上传 ----------
  api.post('/uploads', json, h(async (req, res) => res.json(await uploads.start(req.svc, req.body ?? {}))))
  api.get('/uploads/:id', h(async (req, res) => res.json(await uploads.status(req.svc, req.params.id))))
  api.put(
    '/uploads/:id/chunks/:index',
    express.raw({ type: () => true, limit: Math.max(config.chunkSize, 32 * 1024 * 1024) }),
    h(async (req, res) => {
      if (!/^\d{1,9}$/.test(req.params.index)) throw new FsError(400, 'INVALID_CHUNK', '分片序号无效')
      res.json(await uploads.writeChunk(req.svc, req.params.id, Number(req.params.index), req.body))
    })
  )
  api.post('/uploads/:id/complete', h(async (req, res) => res.json(await uploads.complete(req.svc, req.params.id))))
  api.delete('/uploads/:id', h(async (req, res) => (await uploads.abort(req.svc, req.params.id), res.status(204).end())))

  api.use((req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: '接口不存在' } }))

  // ---------- 生产模式：托管前端构建产物 ----------
  const dist = path.join(ROOT_DIR, 'dist')
  if (fsSync.existsSync(path.join(dist, 'index.html'))) {
    app.use((req, res, next) => {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; frame-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'"
      )
      next()
    })
    app.use(express.static(dist))
    app.get(/^\/(?!api\/).*/, (req, res) => res.sendFile(path.join(dist, 'index.html')))
  }

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof FsError) {
      return res.status(err.status).json({ error: { code: err.code, message: err.message } })
    }
    if (err.type === 'entity.too.large') return res.status(413).json({ error: { code: 'PAYLOAD_TOO_LARGE', message: '请求体过大' } })
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: { code: 'BAD_JSON', message: '请求格式错误' } })
    if (err.type === 'request.aborted' || err.code === 'ECONNRESET') return // 客户端中断（断网/暂停），无需响应
    if (err.code === 'ENOSPC') return res.status(507).json({ error: { code: 'DISK_FULL', message: '服务器磁盘空间不足' } })
    console.error(err)
    res.status(500).json({ error: { code: 'INTERNAL', message: '服务器内部错误' } })
  })

  return app
}

/** @returns undefined=忽略 Range；null=不可满足；对象=有效区间 */
function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m || (m[1] === '' && m[2] === '')) return undefined
  let start
  let end
  if (m[1] === '') {
    const n = Number(m[2])
    if (n === 0) return null
    start = Math.max(0, size - n)
    end = size - 1
  } else {
    start = Number(m[1])
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1)
  }
  if (start >= size || start > end) return null
  return { start, end }
}

function contentDisposition(name, type) {
  const fallback = name.replace(/[^\x20-\x7e]|["\\%;]/g, '_')
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
  return `${type}; filename="${fallback}"; filename*=UTF-8''${encoded}`
}
