import { test } from 'node:test'
import assert from 'node:assert/strict'
import { drag, canDropOn, pathsFromEvent, DRAG_MIME } from './dragPaths.js'
import { parentOf, baseName } from './paths.js'

test('canDropOn：不能放进自己或子孙；前缀相似但不是子孙的可以；没有拖拽时一律不可放', () => {
  drag.paths = ['/a', '/b/c']
  assert.equal(canDropOn('/x'), true)
  assert.equal(canDropOn('/a'), false) // 自己
  assert.equal(canDropOn('/a/sub'), false) // 子孙
  assert.equal(canDropOn('/b/c/d/e'), false)
  assert.equal(canDropOn('/ab'), true) // "/ab" 只是前缀相同，不是 /a 的子孙
  assert.equal(canDropOn('/b'), true) // 被拖项的上级：允许（服务端会把“已在此处”的项目跳过）
  drag.paths = []
  assert.equal(canDropOn('/x'), false)
})

test('pathsFromEvent：优先使用模块变量；否则读 dataTransfer；脏数据不会抛错', () => {
  drag.paths = ['/m1', '/m2']
  const dt = (v) => ({ dataTransfer: { getData: (k) => (k === DRAG_MIME ? v : '') } })
  assert.deepEqual(pathsFromEvent(dt('["/ignored"]')), ['/m1', '/m2'])
  drag.paths = []
  assert.deepEqual(pathsFromEvent(dt('["/a","/b"]')), ['/a', '/b'])
  assert.deepEqual(pathsFromEvent(dt('["/a", 1, null, {"x":1}]')), ['/a']) // 只保留字符串
  assert.deepEqual(pathsFromEvent(dt('not json')), [])
  assert.deepEqual(pathsFromEvent(dt('{"a":1}')), [])
  assert.deepEqual(pathsFromEvent(dt('')), [])
})

test('parentOf / baseName', () => {
  assert.equal(parentOf('/a/b/c.txt'), '/a/b')
  assert.equal(parentOf('/a'), '/')
  assert.equal(baseName('/a/b/c.txt'), 'c.txt')
  assert.equal(baseName('/中文 文件夹/子 文件.md'), '子 文件.md')
})
