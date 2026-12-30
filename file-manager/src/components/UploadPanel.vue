<script setup>
import { ref, computed } from 'vue'
import { formatSize, formatSpeed, formatEta } from '../utils/format.js'

const props = defineProps({ tasks: Array, stats: Object })
const emit = defineEmits(['pause', 'resume', 'cancel', 'retry', 'remove', 'clear', 'pause-all', 'resume-all', 'retry-failed', 'cancel-all'])
const collapsed = ref(false)

// 上传整个文件夹可能有成千上万个文件：只渲染前 MAX_ROWS 个，按“正在上传 → 出错 → 暂停 → 排队 → 完成”排序
const MAX_ROWS = 100
const ORDER = { uploading: 0, retrying: 0, error: 1, paused: 2, queued: 3, done: 4, canceled: 5 }
const visible = computed(() => {
  const all = props.tasks
  if (all.length <= MAX_ROWS) return all
  return [...all].sort((a, b) => ORDER[a.status] - ORDER[b.status]).slice(0, MAX_ROWS)
})
const hidden = computed(() => props.tasks.length - visible.value.length)

const count = (...st) => props.tasks.reduce((n, t) => n + (st.includes(t.status) ? 1 : 0), 0)
const running = computed(() => count('uploading', 'retrying', 'queued'))
const paused = computed(() => count('paused'))
const failed = computed(() => count('error'))
const unfinished = computed(() => props.tasks.length - count('done', 'canceled'))

const pct = (t) => (t.size ? Math.min(100, (t.loaded / t.size) * 100) : t.status === 'done' ? 100 : 0)

function statusText(t) {
  switch (t.status) {
    case 'queued': return '排队中'
    case 'uploading': {
      const eta = t.speed > 0 ? formatEta((t.size - t.loaded) / t.speed) : ''
      return [formatSpeed(t.speed), eta && `剩余 ${eta}`].filter(Boolean).join(' · ') || '上传中'
    }
    case 'retrying':
      return t.retry?.waitingOnline ? '网络已断开，恢复后自动继续' : `网络异常，${Math.ceil((t.retry?.delay || 0) / 1000)} 秒后第 ${t.retry?.attempt} 次重试`
    case 'paused': return '已暂停，可从断点继续'
    case 'done': return t.resultName && t.resultName !== t.name ? `已完成（同名，已保存为 ${t.resultName}）` : '已完成'
    case 'error': return t.error
    case 'canceled': return '已取消'
  }
}
</script>

<template>
  <section v-if="tasks.length" class="upanel" aria-label="上传列表">
    <header class="upanel-head">
      <button class="upanel-title" @click="collapsed = !collapsed" :aria-expanded="!collapsed">
        <span>上传 {{ stats.done }}/{{ stats.count }}</span>
        <span class="upanel-pct">{{ stats.percent }}%</span>
        <span class="chev" :class="{ up: collapsed }">⌄</span>
      </button>
      <button class="ibtn" @click="emit('clear')">清除已完成</button>
    </header>
    <div class="upanel-total"><span :style="{ width: stats.percent + '%' }"></span></div>

    <div v-show="!collapsed" class="ubulk" role="group" aria-label="批量操作">
      <button v-if="running" class="ibtn" @click="emit('pause-all')">全部暂停</button>
      <button v-if="paused" class="ibtn" @click="emit('resume-all')">全部继续（{{ paused }}）</button>
      <button v-if="failed" class="ibtn" @click="emit('retry-failed')">重试失败项（{{ failed }}）</button>
      <button v-if="unfinished" class="ibtn danger" @click="emit('cancel-all')">全部取消</button>
    </div>

    <ul v-show="!collapsed" class="ulist">
      <li v-for="t in visible" :key="t.id" class="uitem" :class="t.status">
        <span class="ficon">📄</span>
        <div class="umain">
          <div class="uname" :title="t.displayName || t.name">{{ t.displayName || t.name }}</div>
          <div class="ubar" :class="{ warn: t.status === 'retrying', err: t.status === 'error' }"><span :style="{ width: pct(t) + '%' }"></span></div>
          <div class="umeta">
            <span class="ustatus" :class="t.status">{{ statusText(t) }}</span>
            <span class="usize">{{ formatSize(t.status === 'done' ? t.size : t.loaded) }} / {{ formatSize(t.size) }}</span>
          </div>
        </div>
        <div class="uact">
          <button v-if="['uploading', 'retrying', 'queued'].includes(t.status)" class="ibtn" @click="emit('pause', t.id)">暂停</button>
          <button v-if="t.status === 'paused'" class="ibtn" @click="emit('resume', t.id)">继续</button>
          <button v-if="t.status === 'error'" class="ibtn" @click="emit('resume', t.id)">重试</button>
          <button v-if="!['done', 'canceled'].includes(t.status)" class="ibtn danger" @click="emit('cancel', t.id)">取消</button>
          <button v-else class="ibtn" @click="emit('remove', t.id)">移除</button>
        </div>
      </li>
      <li v-if="hidden > 0" class="umore">另有 {{ hidden }} 个文件未列出（队列仍会依次处理）</li>
    </ul>
  </section>
</template>
