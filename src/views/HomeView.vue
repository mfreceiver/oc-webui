<script setup lang="ts">
// M0 启动编排：冷启动状态机（mvp-plan §6 + D7 fail-closed，rev-sgpt F1）。
//
//   checking（getHealth + checkVersionGate；零下游请求——不探测、不挂 SSE）
//     ├─ 门闩 fail（版本不符 / health 结构异常 / 网络错误 / sidecar.ok!==true）
//     │    → gate-failed：展示原因，零下游请求，「重新检测」从 checking 重来
//     └─ pass → probing（probeEndpoints 5 GET）
//          ├─ 含 fail（404+thin_route_not_found，D7）→ probe-failed：不挂 SSE，可重检
//          └─ 全 ok / 含 warn → ready：此刻才挂 SseStatus（SSE 才真正启动），warn 持续展示
import { computed, onMounted, ref } from 'vue'
import { ApiError } from '../api/client'
import { checkVersionGate, getHealth, probeEndpoints, versionGateFromApiError } from '../api/health'
import type { HealthResponse, ProbeOutcome, VersionGateResult } from '../api/health'
import HealthPanel from '../components/HealthPanel.vue'
import SseStatus from '../components/SseStatus.vue'

type Phase = 'checking' | 'gate-failed' | 'probing' | 'probe-failed' | 'ready'

const PHASE_LABELS: Record<Phase, string> = {
  checking: '启动自检：health / 版本门闩',
  'gate-failed': '版本门闩未通过（fail-closed，已停止一切下游请求）',
  probing: '能力探测：5 个加性端点',
  'probe-failed': '能力探测未通过（fail-closed，SSE 未启动）',
  ready: '就绪：门闩通过，SSE 已启动',
}

const phase = ref<Phase>('checking')
/** true while the startup chain is in flight (guards re-entry, disables button). */
const running = ref(false)
const health = ref<HealthResponse | null>(null)
const healthError = ref<string | null>(null)
const versionGate = ref<VersionGateResult | null>(null)
const probe = ref<ProbeOutcome | null>(null)

const isBusy = computed(() => running.value)

async function runStartup(): Promise<void> {
  if (running.value) return
  running.value = true
  phase.value = 'checking'
  health.value = null
  healthError.value = null
  versionGate.value = null
  probe.value = null
  try {
    health.value = await getHealth()
    const gate = checkVersionGate(health.value)
    versionGate.value = gate
    if (gate.status !== 'pass') {
      phase.value = 'gate-failed'
      return
    }
    phase.value = 'probing'
    probe.value = await probeEndpoints()
    phase.value = probe.value.ok ? 'ready' : 'probe-failed'
  } catch (error) {
    // 网络 / HTTP 错误一律视为门闩 fail（fail-closed）。
    health.value = null
    if (error instanceof ApiError) {
      healthError.value =
        error.httpStatus > 0 ? `${error.message}（HTTP ${error.httpStatus}）` : error.message
      versionGate.value = versionGateFromApiError(error) ?? null
    } else {
      healthError.value = error instanceof Error ? error.message : String(error)
    }
    phase.value = 'gate-failed'
  } finally {
    running.value = false
  }
}

onMounted(() => {
  void runStartup()
})
</script>

<template>
  <main class="home">
    <h1>oc-webui <span class="m0-tag">M0 自检</span></h1>
    <p class="phase" :data-phase="phase">{{ PHASE_LABELS[phase] }}</p>
    <div class="panels" :class="{ 'panels--single': phase !== 'ready' }">
      <HealthPanel
        :health="health"
        :health-error="healthError"
        :version-gate="versionGate"
        :probe="probe"
        :busy="isBusy"
        @recheck="runStartup"
      />
      <!-- SSE 仅在 ready 才挂载：门闩/探测 fail-closed 期间零 SSE 连接 -->
      <SseStatus v-if="phase === 'ready'" />
    </div>
  </main>
</template>

<style scoped>
.home {
  max-width: 72rem;
  margin: 0 auto;
  padding: 1.5rem;
}

h1 {
  font-size: 1.25rem;
  margin: 0 0 0.5rem;
}

.m0-tag {
  font-size: 0.75rem;
  font-weight: 500;
  color: #888;
  border: 1px solid currentColor;
  border-radius: 4px;
  padding: 0.1rem 0.4rem;
  vertical-align: middle;
}

.phase {
  margin: 0 0 1rem;
  font-size: 0.85rem;
  color: #666;
}

.panels {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 1rem;
  align-items: start;
}

.panels--single {
  grid-template-columns: 1fr;
}

@media (max-width: 60rem) {
  .panels {
    grid-template-columns: 1fr;
  }
}
</style>
