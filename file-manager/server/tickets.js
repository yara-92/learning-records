import crypto from 'node:crypto'

/**
 * 一次性“下载票据”：先用受 CSRF 保护的 POST 提交要打包的路径，换回一个不可猜测的票据，
 * 再用普通 GET 让浏览器原生下载（流式、可显示在下载列表里）。票据绑定用户、短时有效、存在进程内存中。
 * 多实例部署时请换成共享存储（Redis / 数据库）。
 */
export class TicketStore {
  constructor({ ttlMs = 120_000, perUser = 20 } = {}) {
    Object.assign(this, { ttlMs, perUser })
    this.map = new Map()
    this.timer = setInterval(() => this.prune(), 30_000)
    this.timer.unref()
  }

  create(userId, payload) {
    this.prune()
    const mine = [...this.map.entries()].filter(([, v]) => v.userId === userId)
    for (const [id] of mine.slice(0, Math.max(0, mine.length - this.perUser + 1))) this.map.delete(id) // 只保留最近的若干个
    const id = crypto.randomBytes(16).toString('hex')
    this.map.set(id, { userId, payload, expires: Date.now() + this.ttlMs })
    return id
  }

  /** 票据不存在、已过期或属于别的用户时返回 null（不区分原因，避免泄露） */
  get(userId, id) {
    if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) return null
    const e = this.map.get(id)
    if (!e || e.expires < Date.now() || e.userId !== userId) return null
    return e.payload
  }

  prune() {
    const now = Date.now()
    for (const [id, e] of this.map) if (e.expires < now) this.map.delete(id)
  }

  close() {
    clearInterval(this.timer)
  }
}
