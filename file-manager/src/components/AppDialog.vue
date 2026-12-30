<script setup>
import { ref, watch, nextTick } from 'vue'
import { dialog, settle } from '../composables/useDialog.js'

const input = ref(null)

watch(
  () => dialog.open,
  async (open) => {
    if (open && dialog.kind === 'prompt') {
      await nextTick()
      input.value?.focus()
      // 重命名时只选中文件名主体，不含扩展名
      const dot = dialog.value.lastIndexOf('.')
      input.value?.setSelectionRange(0, dot > 0 ? dot : dialog.value.length)
    }
  }
)

function ok() {
  if (dialog.kind === 'confirm') return settle(true)
  const v = dialog.value.trim()
  const err = dialog.validate?.(dialog.value) || ''
  if (err) {
    dialog.error = err
    return
  }
  settle(v)
}
function cancel() {
  settle(dialog.kind === 'confirm' ? false : null)
}
</script>

<template>
  <div v-if="dialog.open" class="modal-back" @click.self="cancel" @keydown.esc="cancel">
    <form class="dialog" role="dialog" aria-modal="true" :aria-label="dialog.title" @submit.prevent="ok">
      <h2>{{ dialog.title }}</h2>
      <p v-if="dialog.message" class="dialog-msg">{{ dialog.message }}</p>
      <template v-if="dialog.kind === 'prompt'">
        <input ref="input" v-model="dialog.value" class="field" :placeholder="dialog.placeholder" maxlength="255" @input="dialog.error = ''" />
        <p class="field-err" role="alert">{{ dialog.error }}</p>
      </template>
      <div class="dialog-actions">
        <button type="button" class="btn" @click="cancel">取消</button>
        <button type="submit" class="btn" :class="dialog.danger ? 'danger-solid' : 'primary'">{{ dialog.confirmText }}</button>
      </div>
    </form>
  </div>
</template>
