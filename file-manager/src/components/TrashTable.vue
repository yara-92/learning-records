<script setup>
import { iconOf } from '../utils/categories.js'
import { formatSize, formatDate } from '../utils/format.js'

defineProps({ items: Array, total: Number, loading: Boolean, error: String, retentionDays: Number })
const emit = defineEmits(['restore', 'purge', 'empty', 'goto'])

const daysLeft = (t) => Math.max(0, Math.ceil((t.expiresAt - Date.now()) / 86400000))
</script>

<template>
  <div class="table-wrap">
    <div v-if="error" class="state state-error" role="alert"><b>出错了</b><span>{{ error }}</span></div>
    <div v-else-if="loading && !items.length" class="state">正在加载…</div>
    <div v-else-if="!items.length" class="state">
      <b>回收站是空的</b>
      <span>删除的文件会先放在这里，{{ retentionDays }} 天内可以还原。</span>
    </div>
    <template v-else>
      <div class="trash-bar">
        <span>共 {{ total }} 项 · 超过 {{ retentionDays }} 天自动清除</span>
        <button class="btn sm danger-outline" @click="emit('empty')">清空回收站</button>
      </div>
      <table class="ftable">
        <thead>
          <tr>
            <th class="c-name">名称</th>
            <th class="c-size">大小</th>
            <th class="c-date">删除时间</th>
            <th class="c-left">剩余</th>
            <th class="c-act"><span class="sr-only">操作</span></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="t in items" :key="t.id">
            <td class="c-name">
              <div class="name-static">
                <span class="ficon" aria-hidden="true">{{ iconOf(t) }}</span>
                <span class="fname" :title="t.name">{{ t.name }}</span>
                <span v-if="t.type === 'folder'" class="pill">{{ t.itemCount }} 项</span>
              </div>
              <span class="where static" :title="`原位置 ${t.parent}`">原位置 {{ t.parent }}</span>
            </td>
            <td class="c-size">{{ formatSize(t.size) }}</td>
            <td class="c-date">{{ formatDate(t.deletedAt) }}</td>
            <td class="c-left" :class="{ soon: daysLeft(t) <= 3 }">{{ daysLeft(t) }} 天</td>
            <td class="c-act">
              <button class="ibtn" @click="emit('restore', t)">还原</button>
              <button class="ibtn danger" @click="emit('purge', t)">永久删除</button>
            </td>
          </tr>
        </tbody>
      </table>
    </template>
  </div>
</template>
