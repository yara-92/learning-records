import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import path from 'node:path'
import { loadConfig } from '../config.js'
import { createContext } from '../context.js'
import { createApp } from '../app.js'
import { readZip } from './zipReader.js'

let ctx, server, base, tmp
const CHUNK = 256 * 1024
const MB = 1024 * 1024

before(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-test-'))
  const config = loadConfig({
    STORAGE_ROOT: path.join(tmp, 'storage'),
    UPLOAD_TMP_DIR: path.join(tmp, 'tmp'),
    DB_PATH: path.join(tmp, 'app.db'),
    CHUNK_SIZE: String(CHUNK),
    MAX_FILE_SIZE: String(10 * MB),
    QUOTA_BYTES: String(50 * MB)
  })
  ctx = await createContext(config)
  const app = createApp(ctx)
  await new Promise((r) => (server = app.listen(0, '127.0.0.1', r)))
  base = `http://127.0.0.1:${server.address().port}/api`
})

after(async () => {
  await new Promise((r) => server.close(r))
  ctx.close()
  await fs.rm(tmp, { recursive: true, force: true })
})

// ---------- 测试客户端：自带 cookie + CSRF ----------
class Client {
  cookie = ''
  csrf = ''
  user = null
  fetch(method, p, { body, raw, headers = {}, csrf = true } = {}) {
    const h = { ...headers }
    if (this.cookie) h.cookie = this.cookie
    if (csrf && method !== 'GET' && this.csrf) h['x-csrf-token'] = this.csrf
    let b
    if (raw !== undefined) b = raw
    else if (body !== undefined) {
      h['content-type'] = 'application/json'
      b = JSON.stringify(body)
    }
    return fetch(base + p, { method, headers: h, body: b })
  }
  get = (p, o) => this.fetch('GET', p, o)
  post = (p, body, o) => this.fetch('POST', p, { ...o, body })
  async json(method, p, body) {
    return (await this.fetch(method, p, { body })).json()
  }
  async adopt(res) {
    this.cookie = res.headers.getSetCookie()[0].split(';')[0]
    const data = await res.json()
    this.csrf = data.csrfToken
    this.user = data.user
  }
}

async function newUser(name) {
  const c = new Client()
  const r = await c.post('/auth/register', { username: name, password: 'password123' })
  assert.equal(r.status, 201, `register ${name}`)
  await c.adopt(r)
  return c
}

/** 完整上传一个文件，返回 complete 的响应 */
async function uploadFile(c, name, buf, { dir = '/', only } = {}) {
  const init = await (await c.post('/uploads', { dir, name, size: buf.length, fingerprint: 'fp-' + name })).json()
  if (init.error) return { init, res: null }
  for (let i = 0; i < init.totalChunks; i++) {
    if (only && !only.includes(i)) continue
    const part = buf.subarray(i * init.chunkSize, Math.min(buf.length, (i + 1) * init.chunkSize))
    const r = await c.fetch('PUT', `/uploads/${init.uploadId}/chunks/${i}`, { raw: part })
    assert.equal(r.status, 200)
  }
  const res = only ? null : await c.post(`/uploads/${init.uploadId}/complete`, {})
  return { init, res }
}
const q = encodeURIComponent
const names = (r) => r.entries.map((e) => e.name)

// =====================================================================
test('认证：注册 / 登录 / 会话 / 登出', async () => {
  const anon = new Client()
  assert.equal((await anon.get('/list')).status, 401)
  assert.equal((await anon.get('/auth/me')).status, 401)
  assert.equal((await anon.post('/auth/register', { username: 'a', password: 'password123' })).status, 400)
  assert.equal((await anon.post('/auth/register', { username: 'bob!', password: 'password123' })).status, 400)
  assert.equal((await anon.post('/auth/register', { username: 'weakpw', password: '123' })).status, 400)

  const r = await anon.post('/auth/register', { username: 'Alice', password: 'password123' })
  assert.equal(r.status, 201)
  const sc = r.headers.getSetCookie()[0]
  assert.match(sc, /HttpOnly/i)
  assert.match(sc, /SameSite=Strict/i)
  await anon.adopt(r)
  assert.equal((await anon.post('/auth/register', { username: 'alice', password: 'password123' })).status, 409) // 不区分大小写

  const me = await (await anon.get('/auth/me')).json()
  assert.equal(me.user.username, 'Alice')
  assert.equal((await anon.get('/list')).status, 200)

  const other = new Client()
  assert.equal((await other.post('/auth/login', { username: 'alice', password: 'wrong-password' })).status, 401)
  const unknown = await other.post('/auth/login', { username: 'nobody', password: 'wrong-password' })
  assert.equal(unknown.status, 401)
  assert.equal((await unknown.json()).error.message, '用户名或密码错误') // 不泄露用户名是否存在
  const ok = await other.post('/auth/login', { username: 'ALICE', password: 'password123' })
  assert.equal(ok.status, 200)
  await other.adopt(ok)

  assert.equal((await other.post('/auth/logout', {})).status, 204)
  assert.equal((await other.get('/list')).status, 401) // 登出后令牌失效
  assert.equal((await anon.get('/list')).status, 200) // 另一会话不受影响
  // 数据库中只存 token 哈希
  const row = ctx.db.prepare('SELECT id_hash FROM sessions LIMIT 1').get()
  assert.notEqual(row.id_hash, anon.cookie.split('=')[1])
  assert.equal(row.id_hash.length, 64)
})

test('CSRF：写操作必须带令牌，且 Origin 必须同源', async () => {
  const c = await newUser('csrfuser')
  const body = { path: '/', name: 'x' }
  assert.equal((await c.post('/folders', body, { csrf: false })).status, 403)
  assert.equal((await c.post('/folders', body, { headers: { 'x-csrf-token': 'nope' }, csrf: false })).status, 403)
  assert.equal((await c.post('/folders', body, { headers: { origin: 'http://evil.example' } })).status, 403)
  assert.equal((await c.post('/folders', body, { headers: { origin: new URL(base).origin } })).status, 201)
  assert.equal((await c.get('/list')).status, 200) // 读请求不需要令牌
})

test('登录限流：连续失败后锁定，即使密码正确也拒绝', async () => {
  await newUser('lockme')
  const c = new Client()
  for (let i = 0; i < 5; i++) assert.equal((await c.post('/auth/login', { username: 'lockme', password: 'bad-password' })).status, 401)
  const r = await c.post('/auth/login', { username: 'lockme', password: 'password123' })
  assert.equal(r.status, 429)
  assert.match((await r.json()).error.message, /秒后再试/)
})

test('修改密码：校验旧密码，并让其它设备下线', async () => {
  const c1 = await newUser('pwuser')
  const c2 = new Client()
  await c2.adopt(await c2.post('/auth/login', { username: 'pwuser', password: 'password123' }))
  assert.equal((await c1.post('/auth/password', { oldPassword: 'wrong-old', newPassword: 'newpassword1' })).status, 403)
  assert.equal((await c1.post('/auth/password', { oldPassword: 'password123', newPassword: 'short' })).status, 400)
  assert.equal((await c1.post('/auth/password', { oldPassword: 'password123', newPassword: 'newpassword1' })).status, 204)
  assert.equal((await c1.get('/list')).status, 200)
  assert.equal((await c2.get('/list')).status, 401)
  assert.equal((await new Client().post('/auth/login', { username: 'pwuser', password: 'password123' })).status, 401)
  assert.equal((await new Client().post('/auth/login', { username: 'pwuser', password: 'newpassword1' })).status, 200)
})

test('注册可关闭（首个用户除外）', async () => {
  ctx.config.allowRegistration = false
  try {
    assert.equal((await new Client().post('/auth/register', { username: 'latecomer', password: 'password123' })).status, 403)
    assert.equal((await (await fetch(base + '/auth/config')).json()).registrationOpen, false)
  } finally {
    ctx.config.allowRegistration = true
  }
})

// =====================================================================
test('多用户隔离：看不到、读不到、也无法操作别人的文件与上传会话', async () => {
  const a = await newUser('iso_a')
  const b = await newUser('iso_b')
  await a.post('/folders', { path: '/', name: 'private' })
  const { res } = await uploadFile(a, 'secret.txt', Buffer.from('top secret'))
  assert.equal(res.status, 200)

  assert.deepEqual(names(await (await b.get('/list?path=/')).json()), [])
  assert.equal((await b.get('/list?path=/private')).status, 404)
  assert.equal((await b.get(`/files/download?path=${q('/secret.txt')}`)).status, 404)
  assert.deepEqual((await (await b.get('/search?q=secret')).json()).entries, [])
  assert.equal((await b.get(`/list?path=${q('/../' + a.user.id)}`)).status, 403)
  assert.equal((await b.get(`/list?path=${q('/users/' + a.user.id)}`)).status, 404)
  // B 同名同内容上传 → 得到的是 B 自己的文件
  const mine = await uploadFile(b, 'secret.txt', Buffer.from('top secret'))
  assert.equal(mine.res.status, 200)
  assert.notEqual(mine.init.uploadId, (await uploadFile(a, 'secret.txt', Buffer.from('top secret'))).init.uploadId)

  // A 的未完成会话，B 一律 404
  const part = await uploadFile(a, 'big.bin', Buffer.alloc(CHUNK * 2), { only: [0] })
  const id = part.init.uploadId
  assert.equal((await b.get(`/uploads/${id}`)).status, 404)
  assert.equal((await b.fetch('PUT', `/uploads/${id}/chunks/1`, { raw: Buffer.alloc(CHUNK) })).status, 404)
  assert.equal((await b.post(`/uploads/${id}/complete`, {})).status, 404)
  assert.equal((await b.fetch('DELETE', `/uploads/${id}`)).status, 404)
  assert.equal((await a.get(`/uploads/${id}`)).status, 200) // 仍然完好
})

// =====================================================================
test('文件夹 / 名称校验 / 重名', async () => {
  const c = await newUser('names')
  assert.equal((await c.post('/folders', { path: '/', name: 'docs' })).status, 201)
  assert.equal((await c.post('/folders', { path: '/', name: 'docs' })).status, 409)
  for (const bad of ['..', 'a/b', 'a\\b', '.hidden', 'con', 'x.', 'a\u202Eb', '']) {
    assert.equal((await c.post('/folders', { path: '/', name: bad })).status, 400, `应拒绝 ${JSON.stringify(bad)}`)
  }
})

test('批量创建目录（上传整个文件夹的基础）：幂等、可嵌套、逐项报错、隔离', async () => {
  const c = await newUser('ensurer')
  const other = await newUser('ensurer2')
  await uploadFile(c, 'clash', Buffer.from('i am a file'))

  const paths = ['/photos', '/photos/2024/summer', '/photos/2024/winter', '/empty/deep/er', '/clash/sub', '/bad/../x', '/ok/con', '/photos']
  const r = await (await c.post('/folders/ensure', { paths })).json()
  assert.deepEqual(r.failed.map((f) => f.path).sort(), ['/bad/../x', '/clash/sub', '/ok/con'])
  assert.equal(r.failed.find((f) => f.path === '/bad/../x').code, 'PATH_TRAVERSAL')
  assert.equal(r.failed.find((f) => f.path === '/clash/sub').code, 'ALREADY_EXISTS') // 同名的是文件
  assert.equal(r.created, 7) // photos, 2024, summer, winter, empty, deep, er
  assert.deepEqual(names(await (await c.get('/list?path=/photos/2024')).json()), ['summer', 'winter'])
  assert.deepEqual(names(await (await c.get('/list?path=/empty/deep')).json()), ['er'])
  const rootNames = names(await (await c.get('/list?path=/')).json())
  assert.ok(!rootNames.includes('x') && !rootNames.includes('ok')) // 非法路径在创建任何目录之前就被拒绝，没有半成品

  // 幂等
  const again = await (await c.post('/folders/ensure', { paths: ['/photos/2024/summer', '/photos'] })).json()
  assert.deepEqual([again.created, again.failed.length], [0, 0])
  // 可以往新建的深层目录里上传
  const up = await uploadFile(c, 'a.txt', Buffer.from('hi'), { dir: '/photos/2024/summer' })
  assert.equal(up.res.status, 200)
  // 过深 / 参数非法
  const deep = '/' + Array.from({ length: 33 }, (_, i) => 'd' + i).join('/')
  assert.equal((await (await c.post('/folders/ensure', { paths: [deep] })).json()).failed[0].code, 'TOO_DEEP')
  assert.equal((await c.post('/folders/ensure', { paths: [] })).status, 400)
  assert.equal((await c.post('/folders/ensure', { paths: [1] })).status, 400)
  assert.equal((await c.post('/folders/ensure', { paths: Array.from({ length: 1001 }, (_, i) => '/n' + i) })).status, 400)
  assert.equal((await c.post('/folders/ensure', { paths: ['/x'] }, { csrf: false })).status, 403)
  // 隔离：别人的目录结构不受影响
  assert.deepEqual(names(await (await other.get('/list?path=/')).json()), [])
})

test('路径穿越被拒绝（含符号链接逃逸）', async () => {
  const c = await newUser('traversal')
  for (const p of ['/../etc', '/docs/../../x', '/a/./b', '..', '\\windows', '/a\\b']) {
    const r = await c.get(`/list?path=${q(p)}`)
    assert.ok([400, 403].includes(r.status), `${p} → ${r.status}`)
  }
  const d = await (await c.post('/delete', { paths: ['/../x', '/'] })).json()
  assert.equal(d.failed.length, 2)
  assert.equal((await c.get(`/files/download?path=${q('/../../etc/passwd')}`)).status, 403)

  const outside = path.join(tmp, 'outside')
  await fs.mkdir(outside)
  await fs.writeFile(path.join(outside, 'secret.txt'), 'secret')
  try {
    await fs.symlink(outside, path.join(tmp, 'storage', 'users', String(c.user.id), 'link'))
  } catch {
    return // 平台不支持符号链接
  }
  await c.post('/reindex', {})
  assert.ok(!names(await (await c.get('/list?path=/')).json()).includes('link')) // 符号链接不会进入索引
  assert.equal((await c.get(`/files/download?path=${q('/link/secret.txt')}`)).status, 403)
})

test('分片上传、断点续传、合并、Range 下载', async () => {
  const c = await newUser('uploader')
  await c.post('/folders', { path: '/', name: 'docs' })
  const buf = Buffer.alloc(CHUNK * 3 + 1234)
  for (let i = 0; i < buf.length; i++) buf[i] = i % 251
  const { init } = await uploadFile(c, 'big.bin', buf, { dir: '/docs', only: [0, 2] })
  assert.equal(init.totalChunks, 4)
  const again = await (await c.post('/uploads', { dir: '/docs', name: 'big.bin', size: buf.length, fingerprint: 'fp-big.bin' })).json()
  assert.equal(again.uploadId, init.uploadId)
  assert.deepEqual(again.received, [0, 2])
  assert.equal((await c.post(`/uploads/${init.uploadId}/complete`, {})).status, 409)
  assert.equal((await c.fetch('PUT', `/uploads/${init.uploadId}/chunks/1`, { raw: Buffer.alloc(10) })).status, 400)
  for (const i of [1, 3]) {
    const part = buf.subarray(i * CHUNK, Math.min(buf.length, (i + 1) * CHUNK))
    assert.equal((await c.fetch('PUT', `/uploads/${init.uploadId}/chunks/${i}`, { raw: part })).status, 200)
  }
  const done = await c.post(`/uploads/${init.uploadId}/complete`, {})
  assert.equal(done.status, 200)
  const entry = await done.json()
  assert.equal(entry.path, '/docs/big.bin')
  assert.equal((await c.post(`/uploads/${init.uploadId}/complete`, {})).status, 200) // 幂等
  // 上传完成即进入索引
  assert.deepEqual(names(await (await c.get('/list?path=/docs')).json()), ['big.bin'])

  const dl = Buffer.from(await (await c.get(`/files/download?path=${q('/docs/big.bin')}`)).arrayBuffer())
  assert.ok(dl.equals(buf))
  const r = await c.get(`/files/download?path=${q('/docs/big.bin')}`, { headers: { range: 'bytes=10-19' } })
  assert.equal(r.status, 206)
  assert.ok(Buffer.from(await r.arrayBuffer()).equals(buf.subarray(10, 20)))
  assert.equal((await c.get(`/files/download?path=${q('/docs/big.bin')}`, { headers: { range: `bytes=${buf.length + 5}-` } })).status, 416)
})

test('取消与合并同时发生：只会是 成功 / 404 / 409(INCOMPLETE)，绝不会 5xx', async () => {
  const c = await newUser('racer')
  const body = Buffer.alloc(CHUNK * 3, 7)
  const statuses = new Set()
  for (let i = 0; i < 25; i++) {
    const name = `race${i}.bin`
    const { init } = await uploadFile(c, name, body, { only: [0, 1, 2] }) // 分片传完，先不合并
    const [done, abort] = await Promise.all([c.post(`/uploads/${init.uploadId}/complete`, {}), c.fetch('DELETE', `/uploads/${init.uploadId}`)])
    const code = done.status === 200 ? 'OK' : (await done.json()).error?.code
    statuses.add(`${done.status}:${code}`)
    // 取消可能发生在合并之前(404)、扫描分片途中(409 INCOMPLETE：此刻会话确实不完整)、或已合并完成(200)
    assert.ok(['200:OK', '404:UPLOAD_NOT_FOUND', '409:INCOMPLETE'].includes(`${done.status}:${code}`), `${name}: complete → ${done.status} ${code}`)
    assert.ok([204, 404].includes(abort.status), `${name}: abort → ${abort.status}`)
  }
  assert.ok(statuses.size >= 1)
  // 取消后预占的配额已释放
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM uploads WHERE user_id = ?').get(c.user.id).c, 0)
})

test('同名自动改名；空文件可上传', async () => {
  const c = await newUser('dups')
  const e1 = await (await uploadFile(c, 'dup.txt', Buffer.from('hello'))).res.json()
  const b = await (await c.post('/uploads', { dir: '/', name: 'dup.txt', size: 5, fingerprint: 'other' })).json()
  await c.fetch('PUT', `/uploads/${b.uploadId}/chunks/0`, { raw: Buffer.from('world') })
  const e2 = await (await c.post(`/uploads/${b.uploadId}/complete`, {})).json()
  assert.deepEqual([e1.name, e2.name], ['dup.txt', 'dup (1).txt'])
  const z = await (await c.post('/uploads', { dir: '/', name: 'empty.txt', size: 0, fingerprint: 'z' })).json()
  assert.equal(z.totalChunks, 0)
  assert.equal((await c.post(`/uploads/${z.uploadId}/complete`, {})).status, 200)
})

test('非法文件上传被拒绝', async () => {
  const c = await newUser('badfiles')
  for (const name of ['evil.exe', 'run.bat', 'shell.php', 'a.php.jpg', 'x.sh', 'evil\u202Egpj.exe']) {
    const r = await c.post('/uploads', { dir: '/', name, size: 10, fingerprint: 'f' })
    assert.ok([400, 415].includes(r.status), `${name} → ${r.status}`)
  }
  assert.equal((await c.post('/uploads', { dir: '/', name: 'huge.zip', size: 11 * MB, fingerprint: 'f' })).status, 413)
  assert.equal((await c.post('/uploads', { dir: '/nope', name: 'a.txt', size: 1, fingerprint: 'f' })).status, 404)
  assert.equal((await c.post('/uploads', { dir: '/', name: 'a.txt', size: 1 })).status, 400)

  await uploadFile(c, 'ok.txt', Buffer.from('x'))
  assert.equal((await c.post('/rename', { path: '/ok.txt', newName: 'ok.exe' })).status, 415)

  const pe = Buffer.alloc(256)
  pe.write('MZ')
  pe.writeUInt32LE(0x80, 0x3c)
  const u1 = await uploadFile(c, 'disguised.txt', pe)
  assert.equal(u1.res.status, 415)
  assert.equal((await uploadFile(c, 'fake.png', Buffer.from('<html>not a png</html>'))).res.status, 415)
  assert.equal((await c.get(`/uploads/${u1.init.uploadId}`)).status, 404) // 非法会话被清除
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20)])
  assert.equal((await uploadFile(c, 'ok.png', png)).res.status, 200)
  assert.equal((await c.get('/uploads/..%2f..%2fetc')).status, 400)
})

test('预览：svg 沙箱 CSP、文本一律 text/plain、下载为附件', async () => {
  const c = await newUser('previewer')
  await uploadFile(c, 'x.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'))
  const p = await c.get(`/files/preview?path=${q('/x.svg')}`)
  assert.match(p.headers.get('content-security-policy'), /sandbox/)
  assert.equal(p.headers.get('x-content-type-options'), 'nosniff')
  await uploadFile(c, 'page.html', Buffer.from('<script>alert(1)</script>'))
  assert.match((await c.get(`/files/preview?path=${q('/page.html')}`)).headers.get('content-type'), /^text\/plain/)
  const d = await c.get(`/files/download?path=${q('/page.html')}`)
  assert.match(d.headers.get('content-disposition'), /^attachment/)
  assert.equal(d.headers.get('content-type'), 'application/octet-stream')
  assert.equal((await new Client().get(`/files/preview?path=${q('/x.svg')}`)).status, 401) // 预览/下载同样需要登录
})

// =====================================================================
test('分页 + 服务端排序 + 搜索分页（含 LIKE 通配符转义）', async () => {
  const c = await newUser('pager')
  await c.post('/folders', { path: '/', name: 'pg' })
  for (let i = 1; i <= 25; i++) await c.post('/folders', { path: '/pg', name: 'd' + String(i).padStart(2, '0') })
  for (const [n, len] of [['f1.txt', 1], ['f2.txt', 2], ['f3.txt', 3]]) await uploadFile(c, n, Buffer.alloc(len, 97), { dir: '/pg' })

  const p0 = await (await c.get('/list?path=/pg&limit=10&offset=0')).json()
  assert.equal(p0.total, 28)
  assert.equal(p0.entries.length, 10)
  assert.equal(p0.hasMore, true)
  assert.equal(p0.entries[0].name, 'd01')
  const p2 = await (await c.get('/list?path=/pg&limit=10&offset=20')).json()
  assert.deepEqual(names(p2), ['d21', 'd22', 'd23', 'd24', 'd25', 'f1.txt', 'f2.txt', 'f3.txt']) // 文件夹始终在前
  assert.equal(p2.hasMore, false)
  const bySize = await (await c.get('/list?path=/pg&limit=500&sort=size&dir=desc')).json()
  assert.deepEqual(names(bySize).slice(-3), ['f3.txt', 'f2.txt', 'f1.txt'])
  assert.equal(names(bySize)[0], 'd01')
  const byName = await (await c.get('/list?path=/pg&limit=500&sort=name&dir=desc')).json()
  assert.equal(names(byName)[0], 'd25')
  assert.equal((await (await c.get('/list?path=/pg&limit=1000&sort=bogus')).json()).limit, 500) // 上限与非法排序键

  const s = await (await c.get('/search?q=d2&limit=4')).json()
  assert.equal(s.total, 6)
  assert.equal(s.entries.length, 4)
  assert.equal(s.hasMore, true)
  assert.equal((await (await c.get('/search?q=d2&limit=4&offset=4')).json()).hasMore, false)

  await c.post('/folders', { path: '/', name: '50%_off' })
  assert.deepEqual(names(await (await c.get(`/search?q=${q('%')}`)).json()), ['50%_off']) // % 与 _ 不当作通配符
  assert.deepEqual(names(await (await c.get(`/search?q=${q('_')}`)).json()), ['50%_off'])
  assert.equal((await c.get('/search?category=bogus')).status, 400)
  assert.equal((await c.get('/search?category[]=image')).status, 200)
})

test('重命名文件夹：整棵子树的索引同步更新；搜索/分类/统计', async () => {
  const c = await newUser('renamer')
  await c.post('/folders', { path: '/', name: '报告' })
  await c.post('/folders', { path: '/报告', name: '2026' })
  await uploadFile(c, 'q1.txt', Buffer.from('hello'), { dir: '/报告/2026' })
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(10)])
  await uploadFile(c, 'pic.png', png, { dir: '/报告' })

  assert.equal((await c.post('/rename', { path: '/报告', newName: '年度报告' })).status, 200)
  assert.equal((await c.get('/list?path=/报告')).status, 404)
  assert.deepEqual(names(await (await c.get('/list?path=/年度报告/2026')).json()), ['q1.txt'])
  const hit = (await (await c.get('/search?q=q1')).json()).entries[0]
  assert.equal(hit.path, '/年度报告/2026/q1.txt')
  assert.equal(hit.parent, '/年度报告/2026')
  assert.deepEqual(names(await (await c.get('/search?category=image')).json()), ['pic.png'])
  assert.equal((await c.post('/rename', { path: '/年度报告', newName: '年度报告' })).status, 200) // 同名：无操作
  assert.equal((await c.post('/rename', { path: '/nope', newName: 'a' })).status, 404)

  const u = await (await c.get('/usage')).json()
  assert.equal(u.fileCount, 2)
  assert.equal(u.folderCount, 2)
  assert.equal(u.byCategory.image.count, 1)
  assert.equal(u.filesSize, 5 + png.length)
  assert.equal(u.used, u.filesSize)
})

// =====================================================================
test('回收站：删除 → 还原（子树索引）→ 同名冲突 → 缺失上级自动重建 → 永久删除', async () => {
  const c = await newUser('trasher')
  await c.post('/folders', { path: '/', name: 'proj' })
  await c.post('/folders', { path: '/proj', name: 'sub' })
  await uploadFile(c, 'a.txt', Buffer.from('hello'), { dir: '/proj/sub' })

  // 同时选中父文件夹和子项：只会处理父文件夹
  const del = await (await c.post('/delete', { paths: ['/proj', '/proj/sub', '/proj/sub/a.txt'] })).json()
  assert.deepEqual(del.deleted, ['/proj'])
  assert.equal(del.failed.length, 0)
  assert.equal(del.trashIds.length, 1)
  assert.deepEqual(names(await (await c.get('/list?path=/')).json()), [])
  assert.deepEqual((await (await c.get('/search?q=a.txt')).json()).entries, [])
  assert.equal((await c.get(`/files/download?path=${q('/proj/sub/a.txt')}`)).status, 404)

  let t = await (await c.get('/trash')).json()
  assert.equal(t.total, 1)
  assert.equal(t.items[0].name, 'proj')
  assert.equal(t.items[0].itemCount, 3)
  assert.equal(t.items[0].size, 5)
  assert.ok(t.items[0].expiresAt > t.items[0].deletedAt)
  let u = await (await c.get('/usage')).json()
  assert.deepEqual([u.fileCount, u.trashCount, u.trashSize, u.used], [0, 1, 5, 5]) // 回收站占配额

  // 还原
  const r1 = await (await c.post('/trash/restore', { ids: del.trashIds })).json()
  assert.equal(r1.restored[0].path, '/proj')
  assert.deepEqual(names(await (await c.get('/list?path=/proj/sub')).json()), ['a.txt'])
  assert.equal((await (await c.get('/search?q=a.txt')).json()).total, 1)
  assert.equal(await (await c.get(`/files/download?path=${q('/proj/sub/a.txt')}`)).text(), 'hello')
  u = await (await c.get('/usage')).json()
  assert.deepEqual([u.fileCount, u.folderCount, u.trashCount], [1, 2, 0])

  // 同名冲突：还原时自动改名，绝不覆盖
  const d2 = await (await c.post('/delete', { paths: ['/proj/sub/a.txt'] })).json()
  await uploadFile(c, 'a.txt', Buffer.from('new!!'), { dir: '/proj/sub' })
  const r2 = await (await c.post('/trash/restore', { ids: d2.trashIds })).json()
  assert.equal(r2.restored[0].path, '/proj/sub/a (1).txt')
  assert.equal(await (await c.get(`/files/download?path=${q('/proj/sub/a.txt')}`)).text(), 'new!!')
  assert.equal(await (await c.get(`/files/download?path=${q('/proj/sub/a (1).txt')}`)).text(), 'hello')

  // 上级文件夹已被删除：还原时重建；随后还原上级时因同名而改名，子树索引随之改名
  const d3 = await (await c.post('/delete', { paths: ['/proj/sub/a (1).txt'] })).json()
  const d4 = await (await c.post('/delete', { paths: ['/proj'] })).json()
  const r3 = await (await c.post('/trash/restore', { ids: d3.trashIds })).json()
  assert.equal(r3.restored[0].path, '/proj/sub/a (1).txt')
  const r4 = await (await c.post('/trash/restore', { ids: d4.trashIds })).json()
  assert.equal(r4.restored[0].path, '/proj (1)')
  const moved = await (await c.get('/search?q=a.txt')).json()
  assert.deepEqual(moved.entries.map((e) => [e.path, e.parent]), [['/proj (1)/sub/a.txt', '/proj (1)/sub']])
  assert.deepEqual(names(await (await c.get('/list?path=/proj (1)')).json()), ['sub'])

  // 永久删除：磁盘与索引都清掉
  const d5 = await (await c.post('/delete', { paths: ['/proj (1)'] })).json()
  const trashDir = path.join(tmp, 'storage', 'users', String(c.user.id), '.trash', d5.trashIds[0])
  await fs.access(trashDir)
  assert.deepEqual((await (await c.post('/trash/purge', { ids: d5.trashIds })).json()).purged, d5.trashIds)
  await assert.rejects(fs.access(trashDir))
  assert.equal((await (await c.get('/trash')).json()).total, 0)
  assert.equal((await c.post('/trash/restore', { ids: d5.trashIds })).status, 200)
  assert.equal((await (await c.post('/trash/restore', { ids: d5.trashIds })).json()).failed.length, 1) // 已不在回收站
})

test('回收站：清空、自动过期清理、不能操作他人的回收站', async () => {
  const c = await newUser('trash2')
  const other = await newUser('trash3')
  for (const n of ['1.txt', '2.txt', '3.txt']) await uploadFile(c, n, Buffer.from(n))
  const d = await (await c.post('/delete', { paths: ['/1.txt', '/2.txt'] })).json()
  assert.equal(d.trashIds.length, 2)
  // 别人的 ID 无法还原/清除
  assert.equal((await (await other.post('/trash/restore', { ids: d.trashIds })).json()).failed.length, 2)
  assert.deepEqual((await (await other.post('/trash/purge', { ids: d.trashIds })).json()).purged, [])
  assert.equal((await (await c.get('/trash')).json()).total, 2)

  assert.equal((await (await c.post('/trash/empty', {})).json()).purged.length, 2)
  assert.equal((await (await c.get('/trash')).json()).total, 0)
  assert.equal((await (await c.get('/usage')).json()).trashSize, 0)

  // 过期自动清理
  const d2 = await (await c.post('/delete', { paths: ['/3.txt'] })).json()
  ctx.db.prepare('UPDATE trash SET expires_at = 1 WHERE id = ?').run(d2.trashIds[0])
  await ctx.maintenance()
  assert.equal((await (await c.get('/trash')).json()).total, 0)
  await assert.rejects(fs.access(path.join(tmp, 'storage', 'users', String(c.user.id), '.trash', d2.trashIds[0])))
})

test('索引与磁盘不同步时可用 reindex 修复', async () => {
  const c = await newUser('fixer')
  await c.get('/list') // 首次请求会创建该用户的存储目录并建立索引
  const root = path.join(tmp, 'storage', 'users', String(c.user.id))
  await fs.writeFile(path.join(root, 'ghost.txt'), 'boo') // 绕过 API 直接写磁盘
  await fs.mkdir(path.join(root, 'ext-dir'))
  await fs.writeFile(path.join(root, 'ext-dir', 'inner.md'), '# hi')
  assert.deepEqual(names(await (await c.get('/list?path=/')).json()), [])
  const r = await (await c.post('/reindex', {})).json()
  assert.equal(r.indexed, 3)
  assert.deepEqual(names(await (await c.get('/list?path=/')).json()), ['ext-dir', 'ghost.txt'])
  assert.equal((await (await c.get('/search?q=inner')).json()).total, 1)
  await fs.rm(path.join(root, 'ghost.txt'))
  await c.post('/reindex', {})
  assert.deepEqual(names(await (await c.get('/list?path=/')).json()), ['ext-dir'])
})

test('配额：预占进行中的上传；回收站占配额，清空后释放', async () => {
  const c = await newUser('small')
  ctx.db.prepare('UPDATE users SET quota_bytes = ? WHERE id = ?').run(1 * MB, c.user.id)
  const start = (name, size) => c.post('/uploads', { dir: '/', name, size, fingerprint: name })

  const a = await start('a.bin', 700 * 1024)
  assert.equal(a.status, 200)
  const b = await start('b.bin', 700 * 1024)
  assert.equal(b.status, 507) // 700K 已被预占，剩余不足
  await c.fetch('DELETE', `/uploads/${(await a.json()).uploadId}`)
  assert.equal((await start('b.bin', 700 * 1024)).status, 200) // 释放后可以
  await c.fetch('DELETE', `/uploads/${(await (await start('b.bin', 700 * 1024)).json()).uploadId}`)

  const up = await uploadFile(c, 'c.bin', Buffer.alloc(600 * 1024, 1))
  assert.equal(up.res.status, 200)
  const d = await (await c.post('/delete', { paths: ['/c.bin'] })).json()
  assert.equal((await start('d.bin', 600 * 1024)).status, 507) // 回收站仍占空间
  await c.post('/trash/empty', {})
  assert.equal((await start('d.bin', 600 * 1024)).status, 200)
  assert.equal(d.deleted.length, 1)
})

test('删除根目录被拒绝；列表对未登录用户不可用', async () => {
  const c = await newUser('rootdel')
  const root = await (await c.post('/delete', { paths: ['/'] })).json()
  assert.equal(root.failed[0].code, 'CANNOT_DELETE_ROOT')
  assert.equal((await new Client().get('/trash')).status, 401)
})

// =====================================================================
//  移动 / 复制 / 打包下载
// =====================================================================
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)])
const text = async (r) => r.text()

/** 递归列出整棵树（走分页接口）。用来比较“索引”与“重建索引后”是否一致 */
async function treeOf(c, p = '/') {
  const out = []
  for (let offset = 0; ; ) {
    const r = await (await c.get(`/list?path=${q(p)}&limit=100&offset=${offset}`)).json()
    for (const e of r.entries) {
      out.push(`${e.type === 'folder' ? 'D' : 'F'} ${e.path} ${e.size}`)
      if (e.type === 'folder') out.push(...(await treeOf(c, e.path)))
    }
    if (!r.hasMore) break
    offset += r.entries.length
  }
  return out.sort()
}
async function assertIndexMatchesDisk(c, label) {
  const before = await treeOf(c)
  await c.post('/reindex', {})
  assert.deepEqual(await treeOf(c), before, `${label}: 索引与磁盘不一致`)
}
const userRoot = (c) => path.join(tmp, 'storage', 'users', String(c.user.id))

test('目标文件夹选择器：list 支持 type=folder', async () => {
  const c = await newUser('picker')
  await c.post('/folders', { path: '/', name: 'f1' })
  await c.post('/folders', { path: '/', name: 'f2' })
  await uploadFile(c, 'a.txt', Buffer.from('x'))
  const r = await (await c.get('/list?path=/&type=folder')).json()
  assert.deepEqual([names(r), r.total], [['f1', 'f2'], 2]) // 只有文件夹，total 也只统计文件夹
  assert.equal((await (await c.get('/list?path=/')).json()).total, 3)
})

test('移动：冲突自动改名、整棵子树索引同步、跳过/非法目标/嵌套选择/根目录', async () => {
  const c = await newUser('mover')
  for (const [parent, name] of [['/', 'a'], ['/a', 'sub'], ['/', 'b']]) await c.post('/folders', { path: parent, name })
  await uploadFile(c, 'f1.txt', Buffer.from('hello'), { dir: '/a/sub' })
  await uploadFile(c, 'f2.txt', Buffer.from('two'), { dir: '/a' })
  await uploadFile(c, 'f2.txt', Buffer.from('other'), { dir: '/b' }) // 目标里已有同名文件

  const r = await (await c.post('/move', { paths: ['/a/f2.txt', '/a/sub'], dest: '/b' })).json()
  assert.deepEqual(r.moved, [
    { from: '/a/f2.txt', to: '/b/f2 (1).txt', renamed: true },
    { from: '/a/sub', to: '/b/sub', renamed: false }
  ])
  assert.deepEqual(r.failed, [])
  assert.deepEqual(names(await (await c.get('/list?path=/b')).json()), ['sub', 'f2 (1).txt', 'f2.txt'])
  assert.deepEqual(names(await (await c.get('/list?path=/a')).json()), [])
  assert.equal(await text(await c.get(`/files/download?path=${q('/b/f2 (1).txt')}`)), 'two')
  assert.equal(await text(await c.get(`/files/download?path=${q('/b/f2.txt')}`)), 'other') // 绝不覆盖
  assert.equal(await text(await c.get(`/files/download?path=${q('/b/sub/f1.txt')}`)), 'hello')
  const hit = (await (await c.get('/search?q=f1')).json()).entries[0]
  assert.deepEqual([hit.path, hit.parent], ['/b/sub/f1.txt', '/b/sub']) // 子树的 path/parent 都已更新
  await assertIndexMatchesDisk(c, '移动后')

  // 已在目标文件夹：跳过
  assert.deepEqual((await (await c.post('/move', { paths: ['/b/sub'], dest: '/b' })).json()).skipped, [{ path: '/b/sub', reason: '已经在目标文件夹中' }])
  // 不能移进自己 / 子孙
  for (const dest of ['/b', '/b/sub']) {
    const bad = await (await c.post('/move', { paths: ['/b'], dest })).json()
    assert.equal(bad.failed[0].code, 'INVALID_MOVE', `dest=${dest}`)
    assert.deepEqual(bad.moved, [])
  }
  // 父子同时选中：只移动父文件夹
  const nested = await (await c.post('/move', { paths: ['/b', '/b/sub', '/b/f2.txt'], dest: '/a' })).json()
  assert.deepEqual(nested.moved.map((m) => m.to), ['/a/b'])
  assert.deepEqual((await treeOf(c)).filter((t) => t.startsWith('F')), [
    'F /a/b/f2 (1).txt 3', 'F /a/b/f2.txt 5', 'F /a/b/sub/f1.txt 5'
  ])
  // 目标 / 参数错误
  assert.equal((await c.post('/move', { paths: ['/a/b'], dest: '/nope' })).status, 404)
  assert.equal((await c.post('/move', { paths: ['/a/b'], dest: '/a/b/f2.txt' })).status, 400) // 目标是文件
  assert.equal((await c.post('/move', { paths: ['/a/b'], dest: '/../x' })).status, 403)
  assert.equal((await c.post('/move', { paths: [], dest: '/' })).status, 400)
  assert.equal((await c.post('/move', { paths: ['/'], dest: '/a' })).status, 200)
  assert.equal((await (await c.post('/move', { paths: ['/'], dest: '/a' })).json()).failed[0].code, 'CANNOT_MOVE_ROOT')
  assert.equal((await c.post('/move', { paths: ['/a/b'], dest: '/' }, { csrf: false })).status, 403)
  await assertIndexMatchesDisk(c, '全部操作后')
})

test('移动/复制/打包不能越权：别人的路径一律找不到', async () => {
  const a = await newUser('mc_a')
  const b = await newUser('mc_b')
  await a.post('/folders', { path: '/', name: 'secret' })
  await uploadFile(a, 's.txt', Buffer.from('s'), { dir: '/secret' })
  await b.post('/folders', { path: '/', name: 'mine' })
  const mv = await (await b.post('/move', { paths: ['/secret'], dest: '/mine' })).json()
  assert.equal(mv.failed[0].code, 'NOT_FOUND')
  assert.equal((await (await b.post('/copy', { paths: ['/secret/s.txt'], dest: '/mine' })).json()).failed[0].code, 'NOT_FOUND')
  assert.equal((await b.post('/move', { paths: ['/mine'], dest: '/secret' })).status, 404) // 目标是别人的目录
  assert.equal((await b.post('/zip', { paths: ['/secret'] })).status, 400)
  assert.deepEqual(names(await (await a.get('/list?path=/secret')).json()), ['s.txt']) // A 的数据毫发无损
})

test('复制：深拷贝内容与修改时间、副本相互独立、跳过符号链接与隐藏项、冲突改名、不能复制进自己', async () => {
  const c = await newUser('copier')
  await c.get('/list')
  for (const [parent, name] of [['/', 'src'], ['/src', 'deep'], ['/', 'dst']]) await c.post('/folders', { path: parent, name })
  const big = Buffer.alloc(300 * 1024)
  for (let i = 0; i < big.length; i++) big[i] = (i * 7) % 251
  await uploadFile(c, 'a.txt', Buffer.from('AAA'), { dir: '/src' })
  await uploadFile(c, 'b.bin', big, { dir: '/src/deep' })
  // 外部放进磁盘的隐藏文件和符号链接：复制时必须被跳过
  const srcDir = path.join(userRoot(c), 'src')
  await fs.writeFile(path.join(srcDir, '.hidden'), 'h')
  let linked = true
  await fs.symlink('/etc/hostname', path.join(srcDir, 'link')).catch(() => (linked = false))

  const sizeBefore = (await (await c.get('/usage')).json()).filesSize
  const r = await (await c.post('/copy', { paths: ['/src'], dest: '/dst' })).json()
  assert.deepEqual(r.copied, [{ from: '/src', to: '/dst/src', renamed: false }])
  assert.deepEqual(names(await (await c.get('/list?path=/dst/src')).json()), ['deep', 'a.txt']) // 没有 .hidden / link
  assert.ok(Buffer.from(await (await c.get(`/files/download?path=${q('/dst/src/deep/b.bin')}`)).arrayBuffer()).equals(big))
  assert.equal(await text(await c.get(`/files/download?path=${q('/dst/src/a.txt')}`)), 'AAA')
  const m1 = (await (await c.get('/list?path=/src')).json()).entries.find((e) => e.name === 'a.txt').mtime
  const m2 = (await (await c.get('/list?path=/dst/src')).json()).entries.find((e) => e.name === 'a.txt').mtime
  assert.ok(Math.abs(m1 - m2) <= 1, `修改时间应保留：${m1} vs ${m2}`)
  assert.equal((await (await c.get('/usage')).json()).filesSize, sizeBefore + 3 + big.length) // 空间统计同步增加
  assert.deepEqual((await (await c.get('/search?q=b.bin')).json()).entries.map((e) => e.path).sort(), ['/dst/src/deep/b.bin', '/src/deep/b.bin'])

  // 副本与原件相互独立
  await c.post('/rename', { path: '/src/a.txt', newName: 'a2.txt' })
  assert.deepEqual(names(await (await c.get('/list?path=/dst/src')).json()), ['deep', 'a.txt'])

  // 再复制一次：冲突改名；复制到同一文件夹：生成副本
  assert.deepEqual((await (await c.post('/copy', { paths: ['/src'], dest: '/dst' })).json()).copied[0].to, '/dst/src (1)')
  const dup = await (await c.post('/copy', { paths: ['/src/a2.txt'], dest: '/src' })).json()
  assert.deepEqual(dup.copied, [{ from: '/src/a2.txt', to: '/src/a2 (1).txt', renamed: true }])
  // 不能复制进自己
  assert.equal((await (await c.post('/copy', { paths: ['/src'], dest: '/src/deep' })).json()).failed[0].code, 'INVALID_MOVE')
  assert.equal((await (await c.post('/copy', { paths: ['/'], dest: '/dst' })).json()).failed[0].code, 'CANNOT_COPY_ROOT')

  // 没有残留的临时目录
  assert.deepEqual(await fs.readdir(path.join(userRoot(c), '.tmp')), []) // 暂存目录已清空
  for (const d of [path.join(userRoot(c), 'dst'), srcDir]) assert.deepEqual((await fs.readdir(d)).filter((n) => n.startsWith('.') && n !== '.hidden'), []) // 目标/源目录里没有任何临时痕迹
  if (linked) assert.ok(!(await fs.readdir(path.join(userRoot(c), 'dst', 'src'))).includes('link'))
  await assertIndexMatchesDisk(c, '复制后')
})

test('复制的保护：配额 / 条目数上限（失败后不留半成品）', async () => {
  const c = await newUser('copyquota')
  await c.get('/list')
  ctx.db.prepare('UPDATE users SET quota_bytes = ? WHERE id = ?').run(1 * MB, c.user.id)
  await c.post('/folders', { path: '/', name: 'd' })
  await uploadFile(c, 'big.bin', Buffer.alloc(400 * 1024, 3))
  assert.equal((await (await c.post('/copy', { paths: ['/big.bin'], dest: '/d' })).json()).copied.length, 1) // 800K ≤ 1MB
  const over = await (await c.post('/copy', { paths: ['/big.bin'], dest: '/d' })).json() // 再复制 → 1.2MB
  assert.equal(over.failed[0].code, 'QUOTA_EXCEEDED')
  assert.deepEqual(names(await (await c.get('/list?path=/d')).json()), ['big.bin']) // 没有创建任何副本
  assert.deepEqual((await fs.readdir(path.join(userRoot(c), 'd'))).filter((n) => n.startsWith('.')), []) // 目标里没有临时目录
  assert.deepEqual(await fs.readdir(path.join(userRoot(c), '.tmp')), []) // 暂存目录也是空的（失败的复制已清理）

  // 条目数上限：索引里能看到的数量超限 → 提前拒绝；索引不同步（磁盘上有更多）时由 Provider 兜底并清理
  const svc = await ctx.svcFor(ctx.auth.getUserById(c.user.id))
  const prev = svc.copyMaxEntries
  svc.copyMaxEntries = 2
  try {
    await c.post('/folders', { path: '/', name: 'three' })
    for (const n of ['1.txt', '2.txt', '3.txt']) await uploadFile(c, n, Buffer.from(n), { dir: '/three' })
    assert.equal((await (await c.post('/copy', { paths: ['/three'], dest: '/d' })).json()).failed[0].code, 'TOO_MANY_ITEMS')
    await fs.mkdir(path.join(userRoot(c), 'drift'))
    for (const n of ['x1', 'x2', 'x3']) await fs.writeFile(path.join(userRoot(c), 'drift', n + '.txt'), n) // 绕过索引直接写磁盘
    await c.post('/reindex', {})
    await fs.writeFile(path.join(userRoot(c), 'drift', 'x4.txt'), 'x4') // 索引之后再多一个
    assert.equal((await (await c.post('/copy', { paths: ['/drift'], dest: '/d' })).json()).failed[0].code, 'TOO_MANY_ITEMS')
    assert.deepEqual((await fs.readdir(path.join(userRoot(c), 'd'))).filter((n) => n.startsWith('.')), [])
    assert.deepEqual(await fs.readdir(path.join(userRoot(c), '.tmp')), []) // Provider 兜底后已清理暂存目录
  } finally {
    svc.copyMaxEntries = prev
  }
})

test('打包下载：多选 + 文件夹 + 空文件夹 + 中文文件名 + 重名，内容与压缩方式正确', async () => {
  const c = await newUser('zipper')
  for (const [parent, name] of [['/', 'docs'], ['/docs', 'sub'], ['/docs', 'empty'], ['/', 'pics'], ['/', 'x'], ['/', 'y']]) await c.post('/folders', { path: parent, name })
  await uploadFile(c, 'a.txt', Buffer.from('AAA'), { dir: '/docs' })
  await uploadFile(c, 'b.md', Buffer.from('# B'), { dir: '/docs/sub' })
  await uploadFile(c, 'photo.png', PNG, { dir: '/pics' })
  await uploadFile(c, '中文 文件.txt', Buffer.from('你好，世界'))
  await uploadFile(c, 'note.txt', Buffer.from('X'), { dir: '/x' })
  await uploadFile(c, 'note.txt', Buffer.from('Y'), { dir: '/y' })

  const prep = await (await c.post('/zip', { paths: ['/docs', '/pics/photo.png', '/中文 文件.txt'] })).json()
  assert.match(prep.ticket, /^[a-f0-9]{32}$/)
  assert.deepEqual([prep.count, prep.emptyDirs, prep.totalSize], [4, 1, 3 + 3 + PNG.length + Buffer.byteLength('你好，世界')])
  assert.match(prep.filename, /^下载内容-\d{8}-\d{4}\.zip$/)

  const res = await c.get(`/zip/${prep.ticket}`)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'application/zip')
  assert.match(res.headers.get('content-disposition'), /^attachment; filename="[^"]*"; filename\*=UTF-8''%E4%B8%8B%E8%BD%BD/)
  assert.equal(res.headers.get('content-length'), null) // 流式输出，没有预先计算的长度
  assert.equal(res.headers.get('cache-control'), 'no-store')
  const zip = readZip(Buffer.from(await res.arrayBuffer()))
  assert.deepEqual([...zip.keys()].sort(), ['docs/a.txt', 'docs/empty/', 'docs/sub/b.md', 'photo.png', '中文 文件.txt'])
  assert.equal(zip.get('docs/a.txt').data.toString(), 'AAA')
  assert.equal(zip.get('docs/sub/b.md').data.toString(), '# B')
  assert.equal(zip.get('中文 文件.txt').data.toString(), '你好，世界')
  assert.ok(zip.get('photo.png').data.equals(PNG))
  assert.equal(zip.get('photo.png').method, 0) // 已压缩格式：存储
  assert.equal(zip.get('docs/a.txt').method, 8) // 文本：deflate
  assert.ok(zip.get('docs/empty/').isDir)
  assert.equal((await c.get(`/zip/${prep.ticket}`)).status, 200) // 票据在有效期内可重复使用

  // 单个文件夹：用文件夹名命名；重名的多选项：压缩包内路径自动去重
  assert.equal((await (await c.post('/zip', { paths: ['/docs'] })).json()).filename, 'docs.zip')
  const dup = await (await c.post('/zip', { paths: ['/x/note.txt', '/y/note.txt'] })).json()
  const dupZip = readZip(Buffer.from(await (await c.get(`/zip/${dup.ticket}`)).arrayBuffer()))
  assert.deepEqual([...dupZip.keys()].sort(), ['note (1).txt', 'note.txt'])
  assert.deepEqual([dupZip.get('note.txt').data.toString(), dupZip.get('note (1).txt').data.toString()], ['X', 'Y'])

  // 部分路径不存在：照常打包其余的，并报告失败项
  const part = await (await c.post('/zip', { paths: ['/docs', '/nope.txt'] })).json()
  assert.equal(part.failed[0].code, 'NOT_FOUND')
  assert.equal(part.count, 2)
})

test('打包下载：票据绑定用户 / 需要登录与 CSRF / 过期 / 限制', async () => {
  const c = await newUser('zip_auth')
  const other = await newUser('zip_other')
  await uploadFile(c, 'f.txt', Buffer.from('f'))
  const prep = await (await c.post('/zip', { paths: ['/f.txt'] })).json()

  assert.equal((await other.get(`/zip/${prep.ticket}`)).status, 404) // 别人拿到票据也下不了
  assert.equal((await new Client().get(`/zip/${prep.ticket}`)).status, 401)
  assert.equal((await c.get('/zip/not-a-ticket')).status, 404)
  assert.equal((await c.post('/zip', { paths: ['/f.txt'] }, { csrf: false })).status, 403)
  assert.equal((await c.post('/zip', { paths: [] })).status, 400)
  assert.equal((await c.post('/zip', { paths: ['/'] })).status, 400) // 根目录不能打包
  ctx.tickets.map.get(prep.ticket).expires = Date.now() - 1
  assert.equal((await c.get(`/zip/${prep.ticket}`)).status, 404) // 过期

  const svc = await ctx.svcFor(ctx.auth.getUserById(c.user.id))
  const prev = [svc.zipMaxFiles, svc.zipMaxBytes]
  try {
    await uploadFile(c, 'g.txt', Buffer.from('gg'))
    await uploadFile(c, 'h.txt', Buffer.from('hhh'))
    svc.zipMaxFiles = 2
    const many = await c.post('/zip', { paths: ['/f.txt', '/g.txt', '/h.txt'] })
    assert.equal(many.status, 413)
    assert.equal((await many.json()).error.code, 'TOO_MANY_FILES')
    svc.zipMaxFiles = 20000
    svc.zipMaxBytes = 4
    assert.equal((await (await c.post('/zip', { paths: ['/f.txt', '/g.txt', '/h.txt'] })).json()).error.code, 'ZIP_TOO_LARGE')
  } finally {
    ;[svc.zipMaxFiles, svc.zipMaxBytes] = prev
  }
})

test('打包下载：请求之后文件被删除 / 被改动 → 跳过已删除项，使用最新内容', async () => {
  const c = await newUser('zip_race')
  await uploadFile(c, 'keep.txt', Buffer.from('keep'))
  await uploadFile(c, 'gone.txt', Buffer.from('gone'))
  await uploadFile(c, 'edit.txt', Buffer.from('old'))
  const prep = await (await c.post('/zip', { paths: ['/keep.txt', '/gone.txt', '/edit.txt'] })).json()
  await c.post('/delete', { paths: ['/gone.txt'] }) // 打包请求之后被删除
  await fs.writeFile(path.join(userRoot(c), 'edit.txt'), 'much longer new content') // 被改动（大小变了）
  const zip = readZip(Buffer.from(await (await c.get(`/zip/${prep.ticket}`)).arrayBuffer()))
  assert.deepEqual([...zip.keys()].sort(), ['edit.txt', 'keep.txt'])
  assert.equal(zip.get('edit.txt').data.toString(), 'much longer new content') // 大小在下载开始时重新读取，包内数据一致
  const none = await c.post('/zip', { paths: ['/keep.txt'] })
  await c.post('/delete', { paths: ['/keep.txt'] })
  assert.equal((await c.get(`/zip/${(await none.json()).ticket}`)).status, 404) // 全部消失 → 明确的 404，而不是空压缩包
})

test('打包下载：大量文件（300 个）流式生成，不会同时打开所有文件句柄', async () => {
  const c = await newUser('zip_many')
  await c.get('/list')
  const dir = path.join(userRoot(c), 'many')
  await fs.mkdir(dir)
  for (let i = 0; i < 300; i++) await fs.writeFile(path.join(dir, `f${String(i).padStart(3, '0')}.txt`), `content-${i}`)
  await c.post('/reindex', {})
  const prep = await (await c.post('/zip', { paths: ['/many'] })).json()
  assert.equal(prep.count, 300)
  const zip = readZip(Buffer.from(await (await c.get(`/zip/${prep.ticket}`)).arrayBuffer()))
  assert.equal(zip.size, 300)
  assert.equal(zip.get('many/f000.txt').data.toString(), 'content-0')
  assert.equal(zip.get('many/f299.txt').data.toString(), 'content-299')
})

// ---- 流式打包的“失败语义”：取消不泄漏句柄；打包中文件被改动 → 下载失败而不是产出损坏的压缩包 ----
const openFds = () => {
  try {
    return fsSync.readdirSync('/proc/self/fd').length
  } catch {
    return null // 非 Linux：跳过句柄计数
  }
}

test('打包下载：客户端中途取消，服务端停止读取并释放文件句柄', async () => {
  const c = await newUser('zip_abort')
  await c.get('/list')
  const dir = path.join(userRoot(c), 'many')
  await fs.mkdir(dir)
  const fh = await fs.open(path.join(dir, 'big.bin'), 'w') // 300MB 稀疏文件：压缩（全零）需要一点时间，足够在中途取消
  await fh.truncate(300 * MB)
  await fh.close()
  for (let i = 0; i < 20; i++) await fs.writeFile(path.join(dir, `s${i}.txt`), 'small ' + i)
  await c.post('/reindex', {})
  const prep = await (await c.post('/zip', { paths: ['/many'] })).json()

  const baseline = openFds()
  for (let i = 0; i < 8; i++) {
    const ac = new AbortController()
    const res = await fetch(`${base}/zip/${prep.ticket}`, { headers: { cookie: c.cookie }, signal: ac.signal })
    assert.equal(res.status, 200)
    const reader = res.body.getReader()
    await reader.read() // 收到第一块数据后立即取消
    ac.abort()
    await reader.cancel().catch(() => {})
  }
  await new Promise((r) => setTimeout(r, 600))
  if (baseline !== null) assert.ok(openFds() <= baseline + 3, `文件句柄泄漏：${baseline} → ${openFds()}`)
  assert.equal((await c.get('/list')).status, 200) // 服务仍然正常
})

test('打包下载：打包过程中文件被截断 → 连接被中断（下载失败），而不是得到看似完整的残缺 zip', async () => {
  const c = await newUser('zip_corrupt')
  await c.get('/list')
  const file = path.join(userRoot(c), 'victim.bin')
  const fh = await fs.open(file, 'w')
  await fh.truncate(300 * MB)
  await fh.close()
  await c.post('/reindex', {})
  const prep = await (await c.post('/zip', { paths: ['/victim.bin'] })).json()
  const res = await fetch(`${base}/zip/${prep.ticket}`, { headers: { cookie: c.cookie } })
  assert.equal(res.status, 200)
  const reader = res.body.getReader()
  await reader.read() // 已经开始传输
  await fs.truncate(file, 1 * MB) // 此时把源文件截断
  let failed = false
  try {
    for (;;) {
      const { done } = await reader.read()
      if (done) break
    }
  } catch {
    failed = true
  }
  assert.ok(failed, '下载应当失败（连接被中断），而不是正常结束')
  assert.equal((await c.get('/list')).status, 200) // 服务不受影响
})

test('崩溃残留的复制暂存目录由维护任务清理（只清理过期的，不碰进行中的）', async () => {
  const c = await newUser('sweeper')
  await c.get('/list')
  const tmpDir = path.join(userRoot(c), '.tmp')
  await fs.mkdir(path.join(tmpDir, 'stale-copy', 'sub'), { recursive: true })
  await fs.writeFile(path.join(tmpDir, 'stale-copy', 'sub', 'half.bin'), 'half-written')
  await fs.mkdir(path.join(tmpDir, 'fresh-copy'), { recursive: true })
  const old = new Date(Date.now() - 25 * 60 * 60 * 1000)
  await fs.utimes(path.join(tmpDir, 'stale-copy'), old, old)
  await ctx.maintenance()
  assert.deepEqual(await fs.readdir(tmpDir), ['fresh-copy']) // 过期残留被清理，刚创建的（可能正在进行）保留
  assert.deepEqual(names(await (await c.get('/list?path=/')).json()), []) // .tmp 对用户不可见
})
