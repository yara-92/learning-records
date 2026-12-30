import { reactive } from 'vue'

/** 目标文件夹选择器（Promise 风格）：const dest = await pickFolder({...})，取消返回 null */
export const picker = reactive({
  open: false,
  title: '',
  confirmText: '选择',
  startPath: '/',
  exclude: [], // 这些文件夹本身及其子孙不可选（移动/复制文件夹时防止放进自己里面）
  blockSame: null // 在这个文件夹里不可确认（所有项目本来就在这里时，移动没有意义）
})
let resolver = null

export function pickFolder(opts = {}) {
  resolver?.(null)
  Object.assign(picker, { open: true, title: '选择目标文件夹', confirmText: '选择', startPath: '/', exclude: [], blockSame: null, ...opts })
  return new Promise((r) => (resolver = r))
}

export function settlePicker(value) {
  picker.open = false
  const r = resolver
  resolver = null
  r?.(value)
}
