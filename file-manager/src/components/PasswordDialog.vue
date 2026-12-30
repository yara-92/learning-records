<script setup>
import { ref } from 'vue'
import { changePassword } from '../auth/useAuth.js'
import { toast } from '../composables/useToast.js'

const emit = defineEmits(['close'])
const oldPw = ref('')
const newPw = ref('')
const again = ref('')
const error = ref('')
const busy = ref(false)

async function submit() {
  error.value = ''
  if (newPw.value !== again.value) return (error.value = '两次输入的新密码不一致')
  busy.value = true
  try {
    await changePassword(oldPw.value, newPw.value)
    toast.success('密码已修改，其它设备已退出登录')
    emit('close')
  } catch (e) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="modal-back" @click.self="emit('close')" @keydown.esc="emit('close')">
    <form class="dialog" role="dialog" aria-modal="true" aria-label="修改密码" @submit.prevent="submit">
      <h2>修改密码</h2>
      <input v-model="oldPw" class="field" type="password" placeholder="当前密码" autocomplete="current-password" required autofocus />
      <input v-model="newPw" class="field" type="password" placeholder="新密码（至少 8 位）" autocomplete="new-password" required minlength="8" maxlength="128" />
      <input v-model="again" class="field" type="password" placeholder="再次输入新密码" autocomplete="new-password" required minlength="8" maxlength="128" />
      <p class="field-err" role="alert">{{ error }}</p>
      <div class="dialog-actions">
        <button type="button" class="btn" @click="emit('close')">取消</button>
        <button type="submit" class="btn primary" :disabled="busy">修改密码</button>
      </div>
    </form>
  </div>
</template>
