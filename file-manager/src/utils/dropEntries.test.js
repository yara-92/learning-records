import { test } from 'node:test'
import assert from 'node:assert/strict'
import { collect, collectFromFileList, readDataTransfer } from './dropEntries.js'

// ---- 模拟 FileSystemEntry API（readEntries 故意一次只给 2 条，验证“循环读到空为止”）----
const file = (name, content = 'x') => ({ isFile: true, isDirectory: false, name, file: (ok) => ok(new File([content], name)) })
const brokenFile = (name) => ({ isFile: true, isDirectory: false, name, file: (_ok, err) => err(new Error('denied')) })
const dir = (name, children = [], { batch = 2, broken = false } = {}) => ({
  isFile: false,
  isDirectory: true,
  name,
  createReader() {
    let i = 0
    return {
      readEntries(ok, err) {
        if (broken) return err(new Error('denied'))
        const out = children.slice(i, i + batch)
        i += batch
        ok(out)
      }
    }
  }
})
const paths = (r) => r.files.map((f) => f.path).sort()

test('递归读取：保留相对路径（含最外层文件夹名）；readEntries 分批返回也不丢文件', async () => {
  const tree = dir('photos', [
    file('a.jpg'), file('b.jpg'), file('c.jpg'), file('d.jpg'), file('e.jpg'), // 5 个文件，分 3 批
    dir('2024', [file('x.png'), dir('summer', [file('s1.png'), file('s2.png'), file('s3.png')])]),
    dir('2025', [file('y.png')])
  ])
  const r = await collect([{ entry: tree, file: null }])
  assert.deepEqual(paths(r), [
    'photos/2024/summer/s1.png', 'photos/2024/summer/s2.png', 'photos/2024/summer/s3.png', 'photos/2024/x.png',
    'photos/2025/y.png', 'photos/a.jpg', 'photos/b.jpg', 'photos/c.jpg', 'photos/d.jpg', 'photos/e.jpg'
  ])
  assert.deepEqual(r.emptyDirs, [])
  assert.ok(r.files.every((f) => f.file instanceof File))
})

test('空文件夹被记录；只含隐藏文件的文件夹也算空', async () => {
  const tree = dir('proj', [dir('empty'), dir('only-hidden', [file('.DS_Store')]), dir('src', [file('main.js'), dir('nested-empty')])])
  const r = await collect([{ entry: tree, file: null }])
  assert.deepEqual(paths(r), ['proj/src/main.js'])
  assert.deepEqual(r.emptyDirs.sort(), ['proj/empty', 'proj/only-hidden', 'proj/src/nested-empty'])
  assert.equal(r.hidden, 1)
})

test('隐藏文件与隐藏文件夹（.git / .DS_Store）整棵跳过', async () => {
  const tree = dir('repo', [file('README.md'), file('.gitignore'), dir('.git', [file('HEAD'), dir('objects', [file('ab')])]), dir('src', [file('a.js')])])
  const r = await collect([{ entry: tree, file: null }])
  assert.deepEqual(paths(r), ['repo/README.md', 'repo/src/a.js'])
  assert.equal(r.hidden, 2) // .gitignore + .git（整棵子树只计 1）
  assert.deepEqual(r.emptyDirs, [])
})

test('混合拖入：单个文件 + 多个文件夹；无 entry API 时退回 getAsFile', async () => {
  const f = new File(['hi'], 'solo.txt')
  const r = await collect([
    { entry: file('lone.txt'), file: null },
    { entry: dir('d1', [file('1.txt')]), file: null },
    { entry: null, file: f },
    { entry: dir('d2', [file('2.txt')]), file: null }
  ])
  assert.deepEqual(paths(r), ['d1/1.txt', 'd2/2.txt', 'lone.txt', 'solo.txt'])
})

test('读取失败的文件 / 目录只计数，不中断其它内容', async () => {
  const tree = dir('mix', [file('ok.txt'), brokenFile('locked.txt'), dir('secret', [file('x')], { broken: true }), dir('fine', [file('y.txt')])])
  const r = await collect([{ entry: tree, file: null }])
  assert.deepEqual(paths(r), ['mix/fine/y.txt', 'mix/ok.txt'])
  assert.equal(r.unreadable, 2)
})

test('数量上限：超过即停止并标记 truncated', async () => {
  const many = dir('big', Array.from({ length: 50 }, (_, i) => file(`f${i}.txt`)), { batch: 100 })
  const r = await collect([{ entry: many, file: null }], { maxFiles: 10 })
  assert.equal(r.files.length, 10)
  assert.equal(r.truncated, true)
  const small = await collect([{ entry: many, file: null }], { maxFiles: 50 })
  assert.equal(small.files.length, 50)
  assert.equal(small.truncated, false)
})

test('进度回调', async () => {
  const seen = []
  await collect([{ entry: dir('d', [file('a'), file('b'), file('c')]), file: null }], { onProgress: (n) => seen.push(n) })
  assert.equal(seen.at(-1), 3)
})

test('readDataTransfer：目录不取 getAsFile；非文件条目被忽略；无 items 时退回 files', () => {
  const dirEntry = dir('d')
  const fileEntry = file('f.txt')
  const asFile = new File(['x'], 'f.txt')
  const dt = {
    items: [
      { kind: 'file', webkitGetAsEntry: () => dirEntry, getAsFile: () => { throw new Error('目录不应调用 getAsFile') } },
      { kind: 'file', webkitGetAsEntry: () => fileEntry, getAsFile: () => asFile },
      { kind: 'string', webkitGetAsEntry: () => null, getAsFile: () => null },
      { kind: 'file', webkitGetAsEntry: undefined, getAsFile: () => asFile } // 老浏览器
    ]
  }
  const s = readDataTransfer(dt)
  assert.equal(s.length, 3)
  assert.equal(s[0].entry, dirEntry)
  assert.equal(s[0].file, null)
  assert.equal(s[1].file, asFile)
  assert.equal(s[2].entry, null)
  assert.equal(readDataTransfer({ files: [asFile] })[0].file, asFile)
})

test('collectFromFileList：webkitRelativePath；隐藏与上限', () => {
  const mk = (rel, name) => Object.assign(new File(['x'], name), { webkitRelativePath: rel })
  const r = collectFromFileList([mk('album/1.jpg', '1.jpg'), mk('album/sub/2.jpg', '2.jpg'), mk('album/.DS_Store', '.DS_Store'), mk('', 'plain.txt')])
  assert.deepEqual(paths(r), ['album/1.jpg', 'album/sub/2.jpg', 'plain.txt'])
  assert.equal(r.hidden, 1)
  assert.equal(collectFromFileList([mk('a/1', '1'), mk('a/2', '2'), mk('a/3', '3')], { maxFiles: 2 }).truncated, true)
})
