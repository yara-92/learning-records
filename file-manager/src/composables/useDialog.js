import { reactive } from 'vue'

/** 极简 Promise 对话框：const name = await prompt({...}) / const ok = await confirm({...}) */
export const dialog = reactive({
  open: false,
  kind: 'prompt',
  title: '',
  message: '',
  value: '',
  placeholder: '',
  confirmText: '确定',
  danger: false,
  error: '',
  validate: null
})
let resolver = null

function show(kind, opts) {
  resolver?.(null)
  Object.assign(dialog, {
    open: true,
    kind,
    title: '',
    message: '',
    value: '',
    placeholder: '',
    confirmText: '确定',
    danger: false,
    error: '',
    validate: null,
    ...opts
  })
  return new Promise((r) => (resolver = r))
}

export const prompt = (opts) => show('prompt', opts)
export const confirm = (opts) => show('confirm', opts)

export function settle(value) {
  dialog.open = false
  const r = resolver
  resolver = null
  r?.(value)
}
