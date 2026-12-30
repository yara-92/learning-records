/** 文件分类 / 可预览类型 / 预览用 MIME。仅供展示与安全判断，不信任客户端声明的 MIME。 */
const CATEGORY_EXT = {
  image: 'jpg jpeg png gif webp bmp ico avif svg heic tiff',
  video: 'mp4 webm mov mkv avi m4v ogv wmv flv',
  audio: 'mp3 wav ogg flac m4a aac wma opus',
  document: 'pdf doc docx xls xlsx ppt pptx txt md rtf csv odt ods odp epub',
  archive: 'zip rar 7z tar gz tgz bz2 xz',
  code: 'js mjs ts jsx tsx vue json html htm css scss less py java c cpp h hpp go rs rb sql xml yml yaml toml ini log'
}

const EXT_TO_CATEGORY = new Map()
for (const [cat, list] of Object.entries(CATEGORY_EXT)) {
  for (const ext of list.split(' ')) if (!EXT_TO_CATEGORY.has(ext)) EXT_TO_CATEGORY.set(ext, cat)
}

export const CATEGORIES = ['image', 'video', 'audio', 'document', 'archive', 'code', 'other']

export function categoryOf(ext) {
  return EXT_TO_CATEGORY.get(ext) || 'other'
}

// 可内联预览的类型 → [预览类别, 响应 MIME]。html/svg 等活动内容不按原类型内联（svg 仅在严格 CSP 沙箱下作为图片）。
const PREVIEW = {}
const add = (kind, mime, exts) => exts.split(' ').forEach((e) => (PREVIEW[e] = [kind, mime]))
add('image', 'image/png', 'png')
add('image', 'image/jpeg', 'jpg jpeg')
add('image', 'image/gif', 'gif')
add('image', 'image/webp', 'webp')
add('image', 'image/bmp', 'bmp')
add('image', 'image/avif', 'avif')
add('image', 'image/x-icon', 'ico')
add('image', 'image/svg+xml', 'svg')
add('video', 'video/mp4', 'mp4 m4v')
add('video', 'video/webm', 'webm')
add('video', 'video/ogg', 'ogv')
add('video', 'video/quicktime', 'mov')
add('audio', 'audio/mpeg', 'mp3')
add('audio', 'audio/wav', 'wav')
add('audio', 'audio/ogg', 'ogg opus')
add('audio', 'audio/mp4', 'm4a')
add('audio', 'audio/aac', 'aac')
add('audio', 'audio/flac', 'flac')
add('pdf', 'application/pdf', 'pdf')
// 文本类一律以 text/plain 输出，避免 html/js 被浏览器当作活动内容执行
add('text', 'text/plain; charset=utf-8', 'txt md json csv log xml yml yaml ini toml css scss less js mjs ts jsx tsx vue html htm py java c cpp h hpp go rs rb sql')

export function previewKindOf(ext) {
  return PREVIEW[ext]?.[0] || null
}

export function previewMimeOf(ext) {
  return PREVIEW[ext]?.[1] || 'application/octet-stream'
}
