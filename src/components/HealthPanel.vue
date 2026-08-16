<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ApiError } from '../api/client'
import { checkVersionGate, getHealth, probeEndpoints, versionGateFromApiError } from '../api/health'
import type { HealthResponse, ProbeOutcome, VersionGateResult } from '../api/health'

const loading = ref(false)
const health = ref<HealthResponse | null>(null)
const healthError = ref<string | null>(null)
const versionGate = ref<VersionGateResult | null>(null)
const probe = ref<ProbeOutcome | null>(null)

const healthJson = computed(() => {
  if (health.value !== null) return JSON.stringify(health.value, null, 2)
  if (healthError.value !== null) return `获取 /slimapi/health 失败：${healthError.value}`
  return '（尚未检测）'
})

const probeSummary = computed(() => {
  if (probe.value === null) return '（尚未检测）'
  return probe.value.ok
    ? 'PASS：全部 5 个加性端点可用'
    : 'FAIL：存在 404 thin_route_not_found（sidecar 版本过旧）'
})

async function runChecks(): Promise<void> {
  if (loading.value) return
  loading.value = true
  healthError.value = null
  versionGate.value = null
  try {
    health.value = await getHealth()
    versionGate.value = checkVersionGate(health.value)
  } catch (error) {
    health.value = null
    if (error instanceof ApiError) {
      healthError.value =
        error.httpStatus > 0 ? `${error.message}（HTTP ${error.httpStatus}）` : error.message
      versionGate.value = versionGateFromApiError(error)
    } else {
      healthError.value = error instanceof Error ? error.message : String(error)
    }
  }
  // 能力探测内部逐端点容错（网络不通 → warn），不会 reject
  probe.value = await probeEndpoints()
  loading.value = false
}

onMounted(() => {
  void runChecks()
})
</script>

<template>
  <section class="health-panel">
    <header class="health-panel__header">
      <h2>启动自检</h2>
      <button type="button" :disabled="loading" @click="runChecks">
        {{ loading ? '检测中…' : '重新检测' }}
      </button>
    </header>

    <p v-if="healthError" class="health-panel__error" role="alert">
      无法连接 sidecar：{{ healthError }}。请确认网络与 serve mount 配置后重试。
    </p>

    <h3>版本门闩</h3>
    <p
      v-if="versionGate"
      :class="['gate', versionGate.status === 'pass' ? 'gate--pass' : 'gate--fail']"
    >
      <strong>{{ versionGate.status === 'pass' ? 'PASS' : 'FAIL' }}</strong>
      <span>
        客户端 wire 版本 {{ versionGate.clientVersion }}<template
          v-if="versionGate.accepted && versionGate.accepted.length >= 2"
        >
          / sidecar 接受 {{ versionGate.accepted[0] }}–{{ versionGate.accepted[1] }}</template
        >
      </span>
      <span v-if="versionGate.reason" class="gate__reason">{{ versionGate.reason }}</span>
    </p>
    <p v-else class="gate gate--unknown">未获得版本信息</p>

    <h3>能力门闩（5 个加性端点）</h3>
    <p :class="['probe-summary', probe ? (probe.ok ? 'probe-summary--ok' : 'probe-summary--fail') : '']">
      {{ probeSummary }}
    </p>
    <table v-if="probe" class="probe-table">
      <thead>
        <tr>
          <th>端点</th>
          <th>状态</th>
          <th>HTTP</th>
          <th>错误码</th>
          <th>说明</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="item in probe.results" :key="item.path">
          <td><code>{{ item.path }}</code></td>
          <td>
            <span :class="['badge', `badge--${item.status}`]">{{ item.status }}</span>
          </td>
          <td>{{ item.httpStatus ?? '—' }}</td>
          <td>{{ item.errorCode ?? '—' }}</td>
          <td>{{ item.detail ?? '' }}</td>
        </tr>
      </tbody>
    </table>

    <h3>/slimapi/health 原始响应</h3>
    <pre class="health-json">{{ healthJson }}</pre>
  </section>
</template>

<style scoped>
.health-panel {
  max-width: 60rem;
  margin: 0 auto;
  padding: 1rem;
  font-size: 0.9rem;
  color: #1c2733;
  background: #f7f9fb;
}

.health-panel__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
}

.health-panel__header h2 {
  margin: 0;
  font-size: 1.2rem;
}

.health-panel__header button {
  padding: 0.35rem 0.9rem;
  font: inherit;
  cursor: pointer;
  border: 1px solid #3d5a80;
  border-radius: 4px;
  background: #fff;
  color: #3d5a80;
}

.health-panel__header button:disabled {
  cursor: wait;
  opacity: 0.6;
}

.health-panel__error {
  padding: 0.5rem 0.75rem;
  border: 1px solid #c0392b;
  border-radius: 4px;
  background: #fdecea;
  color: #96281b;
}

.gate {
  margin: 0.3rem 0;
}

.gate strong {
  display: inline-block;
  min-width: 3.2rem;
  padding: 0.1rem 0.4rem;
  border-radius: 4px;
  color: #fff;
}

.gate--pass strong {
  background: #2e9e5b;
}

.gate--fail strong {
  background: #c62828;
}

.gate--unknown {
  color: #7a8ba0;
}

.gate__reason {
  display: block;
  margin-top: 0.15rem;
  color: #55636f;
}

.probe-summary--ok {
  color: #2e9e5b;
  font-weight: 600;
}

.probe-summary--fail {
  color: #c62828;
  font-weight: 600;
}

.probe-table {
  width: 100%;
  border-collapse: collapse;
}

.probe-table th,
.probe-table td {
  padding: 0.3rem 0.5rem;
  border: 1px solid #d4dce4;
  text-align: left;
  vertical-align: top;
}

.probe-table th {
  background: #e8eef4;
}

.probe-table code {
  font-size: 0.8rem;
}

.badge {
  display: inline-block;
  min-width: 3rem;
  padding: 0.05rem 0.4rem;
  border-radius: 4px;
  font-weight: 600;
  color: #fff;
  text-align: center;
}

.badge--ok {
  background: #2e9e5b;
}

.badge--fail {
  background: #c62828;
}

.badge--warn {
  background: #b58900;
}

.health-json {
  max-height: 22rem;
  padding: 0.6rem;
  overflow: auto;
  border: 1px solid #d4dce4;
  border-radius: 4px;
  background: #fff;
  font-size: 0.75rem;
  line-height: 1.45;
  white-space: pre-wrap;
  word-break: break-all;
}

@media (prefers-color-scheme: dark) {
  .health-panel {
    color: #dbe4ee;
    background: #141a21;
  }

  .health-panel__header button {
    border-color: #7fa3c9;
    background: #1d2630;
    color: #a9c4de;
  }

  .health-panel__error {
    border-color: #e57368;
    background: #3a1f1b;
    color: #f2b8b0;
  }

  .gate__reason {
    color: #9fb0c0;
  }

  .probe-table th,
  .probe-table td {
    border-color: #2c3947;
  }

  .probe-table th {
    background: #1d2630;
  }

  .health-json {
    border-color: #2c3947;
    background: #0e1319;
  }
}
</style>
