/** 分类展示信息（color 同时用于侧边栏与存储用量条） */
export const CATEGORY_LIST = [
  { key: 'image', label: '图片', icon: '🖼️', color: '#d9467a' },
  { key: 'video', label: '视频', icon: '🎬', color: '#7a4bd6' },
  { key: 'audio', label: '音频', icon: '🎵', color: '#e08a1e' },
  { key: 'document', label: '文档', icon: '📄', color: '#2f7fd8' },
  { key: 'archive', label: '压缩包', icon: '🗜️', color: '#2a9d8f' },
  { key: 'code', label: '代码', icon: '🧩', color: '#5c6b7a' },
  { key: 'other', label: '其他', icon: '📦', color: '#a3acb6' }
]

export const CATEGORY_MAP = Object.fromEntries(CATEGORY_LIST.map((c) => [c.key, c]))

export function iconOf(entry) {
  return entry.type === 'folder' ? '📁' : CATEGORY_MAP[entry.category]?.icon || '📦'
}
