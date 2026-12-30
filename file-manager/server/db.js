import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/**
 * SQLite（Node 内置 node:sqlite，无需原生编译依赖）。
 * 注意：node:sqlite 是同步 API、单连接。事务回调必须是同步函数，不能在事务内 await，
 * 否则其它请求的语句会被卷入同一个事务。
 */
const SCHEMA_V1 = `
CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL,
  username_lower TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  quota_bytes INTEGER NOT NULL,
  indexed_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE sessions (
  id_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

-- 文件元数据索引：列表 / 搜索 / 统计都只读这张表，不再遍历磁盘
CREATE TABLE entries (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  parent TEXT NOT NULL,
  name TEXT NOT NULL,
  name_lower TEXT NOT NULL,
  type TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  mtime INTEGER NOT NULL,
  ext TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL,
  preview TEXT,
  PRIMARY KEY (user_id, path)
) WITHOUT ROWID;
CREATE INDEX entries_parent ON entries(user_id, parent, name_lower);
CREATE INDEX entries_cat ON entries(user_id, type, category);

-- 回收站：一行 = 一次删除的顶层条目；其下的子树快照存放在 trash_entries（相对路径），还原时无需重新扫描磁盘
CREATE TABLE trash (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  original_path TEXT NOT NULL,
  type TEXT NOT NULL,
  ext TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  item_count INTEGER NOT NULL DEFAULT 1,
  deleted_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX trash_user ON trash(user_id, deleted_at);
CREATE INDEX trash_expiry ON trash(expires_at);

CREATE TABLE trash_entries (
  trash_id TEXT NOT NULL REFERENCES trash(id) ON DELETE CASCADE,
  rel TEXT NOT NULL,
  name TEXT NOT NULL,
  name_lower TEXT NOT NULL,
  type TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  mtime INTEGER NOT NULL,
  ext TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL,
  preview TEXT,
  PRIMARY KEY (trash_id, rel)
) WITHOUT ROWID;

-- 进行中的上传会话：用于“预占配额”，避免并发上传突破配额
CREATE TABLE uploads (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  size INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX uploads_user ON uploads(user_id);
`

const MIGRATIONS = [SCHEMA_V1]

export function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;')
  const { user_version: current } = db.prepare('PRAGMA user_version').get()
  for (let v = current; v < MIGRATIONS.length; v++) {
    tx(db, () => {
      db.exec(MIGRATIONS[v])
      db.exec(`PRAGMA user_version = ${v + 1}`)
    })
  }
  return db
}

const depth = new WeakMap()

/** 同步事务；可嵌套（内层直接并入外层） */
export function tx(db, fn) {
  const d = depth.get(db) || 0
  if (d > 0) return fn()
  db.exec('BEGIN IMMEDIATE')
  depth.set(db, 1)
  try {
    const r = fn()
    db.exec('COMMIT')
    return r
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  } finally {
    depth.set(db, 0)
  }
}
