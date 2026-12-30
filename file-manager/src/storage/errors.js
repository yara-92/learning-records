export class ApiError extends Error {
  constructor(status, code, message) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

export class NetworkError extends Error {
  constructor(message = '网络连接失败') {
    super(message)
    this.name = 'NetworkError'
  }
}

export const isAbort = (e) => e?.name === 'AbortError'

/** 可重试：网络错误、超时、限流、5xx、服务端正在合并 */
export function isRetryable(e) {
  if (e instanceof NetworkError) return true
  if (e instanceof ApiError) return [408, 429, 500, 502, 503, 504].includes(e.status) || e.code === 'COMPLETING'
  return false
}
