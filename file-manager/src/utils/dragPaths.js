/**
 * 应用内拖拽（把文件/文件夹拖进某个文件夹 = 移动，按住 Ctrl / ⌥ = 复制）。
 * dragover 阶段浏览器不允许读取 dataTransfer 的内容，只能读到类型，所以被拖动的路径同时放在这个模块级变量里，
 * 供“能不能放在这里”的判断使用（防止把文件夹拖进它自己或子文件夹）。
 * 自定义 MIME 类型不含 "Files"，因此不会触发“从系统拖入文件上传”的遮罩层。
 */
export const DRAG_MIME = 'application/x-fm-paths'
export const drag = { paths: [] }

export const canDropOn = (dest) => drag.paths.length > 0 && drag.paths.every((p) => p !== dest && !dest.startsWith(p + '/'))

export function pathsFromEvent(ev) {
  if (drag.paths.length) return [...drag.paths]
  try {
    const v = JSON.parse(ev.dataTransfer.getData(DRAG_MIME) || '[]')
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []
  } catch {
    return []
  }
}
