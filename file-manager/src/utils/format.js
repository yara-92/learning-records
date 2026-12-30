export function formatSize(n) {
  if (!Number.isFinite(n) || n <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)))
  const v = n / 1024 ** i
  return `${v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`
}

export function formatDate(ms) {
  const d = new Date(ms)
  const p = (x) => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export function formatSpeed(bps) {
  return bps > 0 ? `${formatSize(bps)}/s` : ''
}

export function formatEta(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return ''
  if (sec < 60) return `${Math.ceil(sec)} 秒`
  if (sec < 3600) return `${Math.ceil(sec / 60)} 分钟`
  return `${(sec / 3600).toFixed(1)} 小时`
}

/** 与服务端 validateName 保持一致的前端预校验（服务端仍是最终裁决） */
export function checkName(name) {
  const n = name.trim()
  if (!n) return '名称不能为空'
  if (n.length > 255) return '名称过长'
  if (/[<>:"/\\|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(n)) return '名称不能包含 < > : " / \\ | ? * 及控制字符'
  if (n === '.' || n === '..' || n.startsWith('.')) return '名称不能以“.”开头'
  if (/[. ]$/.test(n)) return '名称不能以点或空格结尾'
  if (/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i.test(n)) return '名称是系统保留名'
  return ''
}

export function extOf(name) {
  const i = name.lastIndexOf('.')
  return i > 0 ? name.slice(i + 1).toLowerCase() : ''
}
