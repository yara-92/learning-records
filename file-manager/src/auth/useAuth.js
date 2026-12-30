import { reactive } from 'vue'
import { http, requestJson } from '../api/http.js'

/** 登录状态（单例）。会话本身是 HttpOnly Cookie，JS 只持有 CSRF 令牌 */
export const auth = reactive({
  ready: false,
  user: null,
  registrationOpen: true,
  expired: false // 使用中会话失效（被踢下线 / 过期）
})

http.onUnauthorized = () => {
  if (auth.user) {
    auth.user = null
    auth.expired = true
    http.csrf = ''
  }
}

function adopt(data) {
  http.csrf = data.csrfToken
  auth.user = data.user
  auth.expired = false
}

export async function checkSession() {
  try {
    auth.registrationOpen = (await requestJson('GET', '/auth/config')).registrationOpen
    adopt(await requestJson('GET', '/auth/me'))
  } catch {
    /* 未登录：显示登录页 */
  } finally {
    auth.ready = true
  }
}

export async function login(username, password) {
  adopt(await requestJson('POST', '/auth/login', { username, password }))
}

export async function register(username, password) {
  adopt(await requestJson('POST', '/auth/register', { username, password }))
}

export async function logout() {
  try {
    await requestJson('POST', '/auth/logout', {})
  } finally {
    auth.user = null
    http.csrf = ''
    auth.registrationOpen = (await requestJson('GET', '/auth/config').catch(() => ({ registrationOpen: true }))).registrationOpen
  }
}

export function changePassword(oldPassword, newPassword) {
  return requestJson('POST', '/auth/password', { oldPassword, newPassword })
}
