import { reactive } from 'vue'

export const toasts = reactive([])
let seq = 0

function push(kind, message, ms = 3800, action = null) {
  const id = ++seq
  toasts.push({ id, kind, message, action })
  setTimeout(() => dismiss(id), ms)
  return id
}

export function dismiss(id) {
  const i = toasts.findIndex((t) => t.id === id)
  if (i >= 0) toasts.splice(i, 1)
}

export const toast = {
  info: (m) => push('info', m),
  success: (m, opts = {}) => push('success', m, opts.ms, opts.action),
  error: (m) => push('error', m, 6000)
}
