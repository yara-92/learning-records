import { isAbort, isRetryable } from './errors.js'

export function abortError() {
  return new DOMException('Aborted', 'AbortError')
}

export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError())
    const t = setTimeout(done, ms)
    const onAbort = () => {
      clearTimeout(t)
      reject(abortError())
    }
    function done() {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** 浏览器离线时挂起，等待 online 事件（或被中断） */
export function waitOnline(signal) {
  return new Promise((resolve, reject) => {
    if (navigator.onLine !== false) return resolve()
    if (signal?.aborted) return reject(abortError())
    const cleanup = () => {
      window.removeEventListener('online', onOnline)
      signal?.removeEventListener('abort', onAbort)
    }
    const onOnline = () => (cleanup(), resolve())
    const onAbort = () => (cleanup(), reject(abortError()))
    window.addEventListener('online', onOnline)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * 指数退避重试（1s,2s,4s… 上限 15s，带抖动）。
 * 离线时不消耗重试次数，等网络恢复后立即继续。
 */
export async function withRetry(fn, { signal, onRetry = () => {}, maxAttempts = 8 } = {}) {
  let attempt = 0
  for (;;) {
    if (signal?.aborted) throw abortError()
    try {
      return await fn()
    } catch (e) {
      if (isAbort(e) || !isRetryable(e)) throw e
      if (navigator.onLine === false) {
        onRetry({ attempt, delay: 0, waitingOnline: true, error: e })
        await waitOnline(signal)
        continue
      }
      attempt++
      if (attempt >= maxAttempts) throw e
      const delay = Math.min(1000 * 2 ** (attempt - 1), 15000) + Math.random() * 300
      onRetry({ attempt, delay, waitingOnline: false, error: e })
      await sleep(delay, signal)
    }
  }
}
