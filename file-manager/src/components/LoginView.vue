<script setup>
import { ref, computed } from 'vue'
import { auth, login, register } from '../auth/useAuth.js'

const mode = ref('login') // 'login' | 'register'
const username = ref('')
const password = ref('')
const confirmPw = ref('')
const busy = ref(false)
const error = ref('')

const isRegister = computed(() => mode.value === 'register')

function switchMode(m) {
  mode.value = m
  error.value = ''
  password.value = confirmPw.value = ''
}

async function submit() {
  error.value = ''
  if (isRegister.value && password.value !== confirmPw.value) {
    error.value = '两次输入的密码不一致'
    return
  }
  busy.value = true
  try {
    await (isRegister.value ? register : login)(username.value.trim(), password.value)
  } catch (e) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <main class="login-page">
    <form class="login-card" @submit.prevent="submit">
      <div class="brand login-brand"><span class="logo" aria-hidden="true"></span>文件管理器</div>
      <h1>{{ isRegister ? '创建账号' : '登录' }}</h1>
      <p v-if="auth.expired && !isRegister" class="login-note" role="status">登录已失效，请重新登录。</p>

      <label class="lf">
        <span>用户名</span>
        <input v-model="username" class="field" autocomplete="username" autofocus required minlength="3" maxlength="32" />
      </label>
      <label class="lf">
        <span>密码</span>
        <input v-model="password" class="field" type="password" :autocomplete="isRegister ? 'new-password' : 'current-password'" required :minlength="isRegister ? 8 : 1" maxlength="128" />
      </label>
      <label v-if="isRegister" class="lf">
        <span>确认密码</span>
        <input v-model="confirmPw" class="field" type="password" autocomplete="new-password" required minlength="8" maxlength="128" />
      </label>
      <p v-if="isRegister" class="login-hint">用户名 3–32 位（字母、数字、_ . -），密码至少 8 位。</p>

      <p class="field-err" role="alert">{{ error }}</p>
      <button class="btn primary login-submit" type="submit" :disabled="busy">{{ busy ? '请稍候…' : isRegister ? '注册并登录' : '登录' }}</button>

      <p class="login-switch">
        <template v-if="isRegister">已有账号？<button type="button" class="link" @click="switchMode('login')">去登录</button></template>
        <template v-else-if="auth.registrationOpen">没有账号？<button type="button" class="link" @click="switchMode('register')">注册</button></template>
        <template v-else>当前不开放注册，请联系管理员。</template>
      </p>
    </form>
  </main>
</template>
