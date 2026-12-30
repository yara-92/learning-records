<script setup>
import { toasts, dismiss } from '../composables/useToast.js'

function run(t) {
  dismiss(t.id)
  t.action.run()
}
</script>

<template>
  <div class="toasts" aria-live="polite">
    <div v-for="t in toasts" :key="t.id" class="toast" :class="t.kind">
      <span>{{ t.message }}</span>
      <button v-if="t.action" class="toast-action" @click="run(t)">{{ t.action.label }}</button>
    </div>
  </div>
</template>
