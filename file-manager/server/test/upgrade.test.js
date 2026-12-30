import { test } from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import fs from 'node:fs/promises'
import path from 'node:path'
import { loadConfig } from '../config.js'
import { createContext } from '../context.js'
import { createApp } from '../app.js'

test('从 v1 升级：首个注册的用户接管遗留文件并自动建立索引；后来的用户看不到', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-upg-'))
  // 模拟 v1 的目录布局：文件直接放在存储根目录
  await fs.mkdir(path.join(tmp, 'storage', 'old-dir'), { recursive: true })
  await fs.writeFile(path.join(tmp, 'storage', 'old.txt'), 'legacy')
  await fs.writeFile(path.join(tmp, 'storage', 'old-dir', 'inner.md'), '# legacy')

  const ctx = await createContext(
    loadConfig({ STORAGE_ROOT: path.join(tmp, 'storage'), UPLOAD_TMP_DIR: path.join(tmp, 'tmp'), DB_PATH: path.join(tmp, 'app.db') })
  )
  const server = await new Promise((r) => { const s = createApp(ctx).listen(0, '127.0.0.1', () => r(s)) })
  const base = `http://127.0.0.1:${server.address().port}/api`
  try {
    const reg = async (username) => {
      const r = await fetch(base + '/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password: 'password123' }) })
      assert.equal(r.status, 201)
      return { cookie: r.headers.getSetCookie()[0].split(';')[0], ...(await r.json()) }
    }
    const list = async (u, p = '/') => (await (await fetch(`${base}/list?path=${encodeURIComponent(p)}`, { headers: { cookie: u.cookie } })).json()).entries.map((e) => e.name)

    const first = await reg('first')
    assert.deepEqual(await list(first), ['old-dir', 'old.txt'])
    assert.deepEqual(await list(first, '/old-dir'), ['inner.md'])
    const second = await reg('second')
    assert.deepEqual(await list(second), []) // 遗留文件只归首个用户
    const usage = await (await fetch(base + '/usage', { headers: { cookie: first.cookie } })).json()
    assert.equal(usage.fileCount, 2)
    await assert.rejects(fs.access(path.join(tmp, 'storage', 'old.txt'))) // 已从根目录移走
  } finally {
    await new Promise((r) => server.close(r))
    ctx.close()
    await fs.rm(tmp, { recursive: true, force: true })
  }
})
