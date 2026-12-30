import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MB = 1024 * 1024
const DAY = 24 * 60 * 60 * 1000

/** 所有配置均可通过环境变量覆盖 */
export function loadConfig(env = process.env) {
  const chunkSize = clamp(Number(env.CHUNK_SIZE) || 2 * MB, 256 * 1024, 32 * MB)
  return {
    port: Number(env.PORT) || 3001,
    host: env.HOST || '127.0.0.1',
    provider: env.STORAGE_PROVIDER || 'local',
    storageRoot: path.resolve(env.STORAGE_ROOT || path.join(ROOT_DIR, 'data', 'storage')),
    // 上传暂存目录必须在存储根目录之外
    tmpDir: path.resolve(env.UPLOAD_TMP_DIR || path.join(ROOT_DIR, 'data', 'tmp')),
    dbPath: path.resolve(env.DB_PATH || path.join(ROOT_DIR, 'data', 'app.db')),
    maxFileSize: Number(env.MAX_FILE_SIZE) || 5 * 1024 * MB, // 单文件上限 5GB
    quotaBytes: Number(env.QUOTA_BYTES) || 20 * 1024 * MB, // 每个用户的默认配额 20GB
    chunkSize,
    sessionTtlMs: Number(env.UPLOAD_SESSION_TTL_MS) || DAY, // 未完成上传会话保留时间

    // 认证
    allowRegistration: env.ALLOW_REGISTRATION !== 'false', // 生产环境建议 false（首个用户始终允许注册）
    adoptLegacy: env.ADOPT_LEGACY !== 'false', // 首个用户自动接管 v1 版本遗留在存储根目录的文件
    trustProxy: parseTrust(env.TRUST_PROXY),
    cookieSecure: env.COOKIE_SECURE === 'true',
    allowedOrigins: (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
    sessionIdleMs: (Number(env.SESSION_IDLE_DAYS) || 7) * DAY, // 滑动过期
    sessionMaxMs: (Number(env.SESSION_MAX_DAYS) || 30) * DAY, // 绝对过期
    loginMaxFailures: Number(env.LOGIN_MAX_FAILURES) || 5,
    loginLockMs: (Number(env.LOGIN_LOCK_MINUTES) || 5) * 60 * 1000,

    // 移动 / 复制 / 打包下载
    copyMaxEntries: Number(env.COPY_MAX_ENTRIES) || 50000, // 一次复制的文件数上限（复制是同步完成的，限制耗时）
    zipMaxFiles: Number(env.ZIP_MAX_FILES) || 20000, // 一次打包的文件数上限
    zipMaxBytes: Number(env.ZIP_MAX_BYTES) || 0, // 一次打包的总字节上限，0 = 不限（打包是流式的，不占用磁盘）
    zipTicketTtlMs: (Number(env.ZIP_TICKET_TTL_SECONDS) || 120) * 1000,

    // 回收站 / 分页
    trashRetentionDays: Number(env.TRASH_RETENTION_DAYS) || 30,
    pageSize: clamp(Number(env.PAGE_SIZE) || 100, 10, 500)
  }
}

function parseTrust(v) {
  if (v === undefined || v === '' || v === 'false') return false
  if (v === 'true') return true
  return /^\d+$/.test(v) ? Number(v) : v
}

function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n))
}
