<script setup>
import { onMounted } from 'vue'
import { auth, checkSession } from './auth/useAuth.js'
import FileManager from './FileManager.vue'
import LoginView from './components/LoginView.vue'
import FolderPicker from './components/FolderPicker.vue'
import AppDialog from './components/AppDialog.vue'
import ToastHost from './components/ToastHost.vue'

onMounted(checkSession)
</script>

<template>
  <div v-if="!auth.ready" class="boot">加载中…</div>
  <!-- :key 绑定用户 ID：切换账号时整个文件管理器（状态、上传队列）重建，不会串数据 -->
  <FileManager v-else-if="auth.user" :key="auth.user.id" />
  <LoginView v-else />
  <FolderPicker />
  <AppDialog />
  <ToastHost />
</template>
