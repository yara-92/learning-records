import { ApiError, NetworkError, isAbort } from '../storage/errors.js'

/** 全局 HTTP 状态：CSRF 令牌（登录后由服务端下发）与 401 回调 */
export const http = { base: '/api', csrf: '', onUnauthorized: null }

export async function requestJson(method, url, body, signal) {
  const headers = {}
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (method !== 'GET' && http.csrf) headers['X-CSRF-Token'] = http.csrf
  let res
  try {
    res = await fetch(http.base + url, {
      method,
      signal,
      credentials: 'same-origin',
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined
    })
  } catch (e) {
    if (isAbort(e)) throw e
    throw new NetworkError()
  }
  if (res.status === 204) return null
  const data = await res.json().catch(() => null)
  if (!res.ok) {
    const err = new ApiError(res.status, data?.error?.code || 'ERROR', data?.error?.message || `请求失败（${res.status}）`)
    if (res.status === 401) http.onUnauthorized?.(err)
    throw err
  }
  return data
}
