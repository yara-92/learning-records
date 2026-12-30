import crypto from 'node:crypto'
import { promisify } from 'node:util'
import { FsError } from './security.js'
import { tx } from './db.js'

const scrypt = promisify(crypto.scrypt)
const N = 16384
const R = 8
const P = 1
const KEYLEN = 64

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16)
  const key = await scrypt(password, salt, KEYLEN, { N, r: R, p: P, maxmem: 64 * 1024 * 1024 })
  return ['scrypt', N, R, P, salt.toString('base64'), key.toString('base64')].join('$')
}

export async function verifyPassword(password, stored) {
  const [alg, n, r, p, salt, hash] = String(stored).split('$')
  if (alg !== 'scrypt') return false
  const expected = Buffer.from(hash, 'base64')
  const key = await scrypt(password, Buffer.from(salt, 'base64'), expected.length, {
    N: Number(n), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024
  })
  return crypto.timingSafeEqual(key, expected)
}

let dummyHash = null // 用户不存在时也做一次等价的哈希计算，避免通过响应时间枚举用户名

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex')
const bad = (status, code, msg) => new FsError(status, code, msg)

export function validateUsername(u) {
  if (typeof u !== 'string' || !/^[A-Za-z0-9_.-]{3,32}$/.test(u)) {
    throw bad(400, 'INVALID_USERNAME', '用户名需为 3–32 位字母、数字、下划线、点或连字符')
  }
  return u
}

export function validatePassword(p) {
  if (typeof p !== 'string' || p.length < 8) throw bad(400, 'WEAK_PASSWORD', '密码至少 8 位')
  if (p.length > 128) throw bad(400, 'WEAK_PASSWORD', '密码过长（最多 128 位）')
  return p
}

/** 登录失败限流：按 “IP+用户名” 与 “IP” 两个维度，防暴力破解，又不至于让攻击者锁死别人的账号 */
export class LoginLimiter {
  constructor({ max = 5, lockMs = 5 * 60 * 1000, windowMs = 15 * 60 * 1000, ipMultiplier = 6 } = {}) {
    Object.assign(this, { max, lockMs, windowMs, ipMultiplier })
    this.map = new Map()
    this.timer = setInterval(() => this.prune(), 60_000)
    this.timer.unref()
  }
  _entry(key) {
    let e = this.map.get(key)
    if (!e) this.map.set(key, (e = { fails: [], lockedUntil: 0 }))
    return e
  }
  check(...keys) {
    const now = Date.now()
    for (const k of keys) {
      const e = this.map.get(k)
      if (e && e.lockedUntil > now) {
        throw bad(429, 'TOO_MANY_ATTEMPTS', `尝试次数过多，请 ${Math.ceil((e.lockedUntil - now) / 1000)} 秒后再试`)
      }
    }
  }
  fail(userKey, ipKey) {
    const now = Date.now()
    for (const [k, max] of [[userKey, this.max], [ipKey, this.max * this.ipMultiplier]]) {
      const e = this._entry(k)
      e.fails = e.fails.filter((t) => now - t < this.windowMs)
      e.fails.push(now)
      if (e.fails.length >= max) {
        e.lockedUntil = now + this.lockMs
        e.fails = []
      }
    }
  }
  reset(userKey) {
    this.map.delete(userKey)
  }
  prune() {
    const now = Date.now()
    for (const [k, e] of this.map) {
      if (e.lockedUntil < now && e.fails.every((t) => now - t > this.windowMs)) this.map.delete(k)
    }
  }
  close() {
    clearInterval(this.timer)
  }
}

const toUser = (r) => ({ id: r.id, username: r.username, quotaBytes: r.quota_bytes, indexedAt: r.indexed_at })

export class AuthService {
  constructor({ db, config }) {
    this.db = db
    this.config = config
    this.limiter = new LoginLimiter({ max: config.loginMaxFailures, lockMs: config.loginLockMs })
  }

  userCount() {
    return this.db.prepare('SELECT COUNT(*) AS c FROM users').get().c
  }

  getUserById(id) {
    const r = this.db.prepare('SELECT * FROM users WHERE id = ?').get(id)
    return r ? toUser(r) : null
  }

  markIndexed(userId) {
    this.db.prepare('UPDATE users SET indexed_at = ? WHERE id = ?').run(Date.now(), userId)
  }

  registrationOpen() {
    return this.config.allowRegistration || this.userCount() === 0
  }

  async register(username, password) {
    validateUsername(username)
    validatePassword(password)
    if (!this.registrationOpen()) throw bad(403, 'REGISTRATION_CLOSED', '当前不开放注册')
    const hash = await hashPassword(password)
    try {
      const r = this.db
        .prepare('INSERT INTO users (username, username_lower, password_hash, quota_bytes, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(username, username.toLowerCase(), hash, this.config.quotaBytes, Date.now())
      return this.getUserById(Number(r.lastInsertRowid))
    } catch (e) {
      if (/UNIQUE/i.test(e.message)) throw bad(409, 'USERNAME_TAKEN', '用户名已被使用')
      throw e
    }
  }

  async login(username, password, ip = '') {
    const uname = typeof username === 'string' ? username.toLowerCase().slice(0, 64) : ''
    const userKey = `${ip}|${uname}`
    const ipKey = `ip:${ip}`
    this.limiter.check(userKey, ipKey)
    const row = typeof password === 'string' && uname ? this.db.prepare('SELECT * FROM users WHERE username_lower = ?').get(uname) : null
    let ok = false
    if (row) ok = await verifyPassword(password, row.password_hash)
    else {
      dummyHash ??= await hashPassword('dummy-password')
      await verifyPassword(typeof password === 'string' ? password : '', dummyHash)
    }
    if (!ok) {
      this.limiter.fail(userKey, ipKey)
      throw bad(401, 'BAD_CREDENTIALS', '用户名或密码错误')
    }
    this.limiter.reset(userKey)
    return toUser(row)
  }

  // ---------- 会话：服务端只存 token 的哈希，即使数据库泄露也无法直接冒用 ----------
  createSession(userId) {
    const token = crypto.randomBytes(32).toString('base64url')
    const csrf = crypto.randomBytes(24).toString('base64url')
    const now = Date.now()
    this.db
      .prepare('INSERT INTO sessions (id_hash, user_id, csrf, created_at, last_seen, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(sha256(token), userId, csrf, now, now, now + this.config.sessionIdleMs)
    return { token, csrf, maxAgeMs: this.config.sessionIdleMs }
  }

  getSession(token) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null
    const idHash = sha256(token)
    const r = this.db
      .prepare(
        `SELECT s.*, u.username, u.quota_bytes, u.indexed_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ?`
      )
      .get(idHash)
    if (!r) return null
    const now = Date.now()
    if (r.expires_at < now || r.created_at + this.config.sessionMaxMs < now) {
      this.db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(idHash)
      return null
    }
    if (now - r.last_seen > 60_000) {
      // 滑动续期（最多每分钟写一次）
      this.db
        .prepare('UPDATE sessions SET last_seen = ?, expires_at = ? WHERE id_hash = ?')
        .run(now, Math.min(now + this.config.sessionIdleMs, r.created_at + this.config.sessionMaxMs), idHash)
    }
    return { idHash, csrf: r.csrf, user: { id: r.user_id, username: r.username, quotaBytes: r.quota_bytes, indexedAt: r.indexed_at } }
  }

  destroySession(token) {
    if (typeof token === 'string') this.db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(sha256(token))
  }

  async changePassword(userId, oldPassword, newPassword, keepIdHash) {
    validatePassword(newPassword)
    const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(userId)
    if (!row || typeof oldPassword !== 'string' || !(await verifyPassword(oldPassword, row.password_hash))) {
      throw bad(403, 'BAD_CREDENTIALS', '当前密码不正确')
    }
    const hash = await hashPassword(newPassword)
    tx(this.db, () => {
      this.db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, userId)
      // 改密后踢掉其它所有设备的登录
      this.db.prepare('DELETE FROM sessions WHERE user_id = ? AND id_hash != ?').run(userId, keepIdHash)
    })
  }

  purgeExpired() {
    this.db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now())
  }

  close() {
    this.limiter.close()
  }
}

/** 常量时间比较两个字符串（先哈希成等长再比较） */
export function safeEqual(a, b) {
  return crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a)).digest(), crypto.createHash('sha256').update(String(b)).digest())
}
