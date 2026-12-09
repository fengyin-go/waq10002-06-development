<template>
  <section class="page" :data-module="meta.key">
    <header class="page-head">
      <div>
        <h2>{{ meta.name }}</h2>
        <p class="page-desc">{{ meta.desc }}</p>
      </div>
      <div class="page-actions">
        <button class="btn primary" data-testid="open-create" type="button" @click="openCreate">
          登记{{ meta.entity }}
        </button>
        <button class="btn" data-testid="export" type="button" @click="exportRows">
          导出{{ meta.name }}清单
        </button>
      </div>
    </header>

    <div class="stat-row">
      <article v-for="item in stats" :key="item.label" class="stat-card">
        <span class="stat-label">{{ item.label }}</span>
        <strong class="stat-value">{{ item.value }}</strong>
      </article>
    </div>

    <p class="status-legend">
      <span v-for="item in statusSummary" :key="item.status" class="legend-item">
        {{ item.status }}：{{ item.count }}
      </span>
    </p>

    <form class="filter-bar" @submit.prevent="reload">
      <label v-for="field in filterFields" :key="field" class="filter-item">
        <span>{{ field }}</span>
        <input v-model="filters[field]" :data-testid="`filter-${field}`" :placeholder="`按${field}检索`" />
      </label>
      <button class="btn" data-testid="query" type="submit">查询</button>
      <button class="btn ghost" data-testid="reset" type="button" @click="resetFilters">重置条件</button>
    </form>

    <div v-if="batchEnabled" class="batch-bar" data-testid="batch-bar">
      <label class="batch-select-all">
        <input
          type="checkbox"
          data-testid="select-all"
          :checked="allVisibleSelected"
          :disabled="!rows.length"
          @change="toggleSelectAll"
        />
        <span>全选本页</span>
      </label>
      <button
        class="btn primary"
        data-testid="batch-confirm"
        type="button"
        :disabled="!selectedCount || batchRunning"
        @click="submitBatch"
      >
        {{ batchRunning ? '批量办理中…' : `批量确认记录（已选 ${selectedCount} 条）` }}
      </button>
      <button
        v-if="selectedCount"
        class="btn ghost"
        data-testid="clear-selection"
        type="button"
        :disabled="batchRunning"
        @click="selectedChecks = []"
      >
        清空选择
      </button>
      <span class="batch-hint">只有未撤回、未确认的读数会真正提交，已确认与已撤回的记录按实际状态回执</span>
    </div>

    <div v-if="batchEnabled && lastBatch" class="batch-result" data-testid="batch-result">
      <div class="batch-result-head">
        <strong>批次 {{ lastBatch.batchId }} 回执</strong>
        <span>共 {{ lastBatch.total }} 条：办成 {{ lastBatch.succeeded }} 条 · 待处理 {{ lastBatch.pending }} 条 · 已撤回 {{ lastBatch.withdrawn }} 条</span>
        <button
          v-if="lastBatch.pending + lastBatch.withdrawn > 0"
          class="btn"
          data-testid="retry-batch"
          type="button"
          :disabled="batchRunning"
          @click="retryLastBatch"
        >
          按原批次重新办理
        </button>
      </div>
      <ul class="batch-item-list">
        <li v-for="item in lastBatch.items" :key="item.id" :data-testid="`batch-item-${item.id}`" :data-outcome="item.outcome">
          <span class="batch-item-id">#{{ item.id }}</span>
          <span :class="['batch-outcome', `outcome-${item.outcome}`]">{{ item.outcome }}</span>
          <span class="batch-item-msg">{{ item.message }}</span>
        </li>
      </ul>
    </div>

    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr>
          <th v-if="batchEnabled" class="col-check">选择</th>
          <th v-for="column in meta.fields" :key="column">{{ column }}</th>
          <th>当前状态</th>
          <th>可执行动作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="String(row.id)" :data-testid="`row-${row.id}`" :data-status="String(row.status)">
          <td v-if="batchEnabled" class="col-check">
            <input
              type="checkbox"
              :data-testid="`select-${row.id}`"
              :value="Number(row.id)"
              v-model="selectedChecks"
            />
          </td>
          <td v-for="column in meta.fields" :key="column">{{ row[column] ?? '—' }}</td>
          <td>
            {{ row.status }}
            <p v-if="isCorrosion" class="cell-hint" :data-testid="`prereq-${row.id}`">
              同点位已确认读数 {{ prereqOf(row).availableCount }}/{{ prereqOf(row).required }}
            </p>
          </td>
          <td class="row-actions">
            <button
              v-for="action in meta.actions"
              :key="action"
              class="link"
              type="button"
              :data-testid="`action-${row.id}-${action}`"
              @click="runAction(action, row)"
            >
              {{ action }}
            </button>
            <div
              v-if="isCorrosion && basisOf(row).length"
              class="basis-box"
              :data-testid="`basis-${row.id}`"
            >
              <span>确认依据（{{ basisOf(row).length }} 条同点位读数）：</span>
              <span v-for="basis in basisOf(row)" :key="Number(basis.id)" class="basis-tag">
                #{{ basis.id }} {{ basis[pointField] }}
              </span>
            </div>
          </td>
        </tr>
        <tr v-if="!rows.length">
          <td :colspan="meta.fields.length + (batchEnabled ? 3 : 2)" class="empty-state">
            暂无{{ meta.name }}数据，可先登记{{ meta.entity }}
          </td>
        </tr>
      </tbody>
    </table></div>

    <div v-if="showCreate" class="modal-backdrop" data-testid="create-modal">
      <form class="modal" @submit.prevent="submitCreate">
        <h3>登记{{ meta.entity }}</h3>
        <label v-for="field in meta.fields" :key="field" class="create-field">
          <span>{{ field }}</span>
          <input v-model="createValues[field]" :data-testid="`create-${field}`" :required="meta.fields.slice(0, 3).includes(field)" />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="showCreate = false">取消</button>
          <button class="btn primary" data-testid="submit-create" type="submit" :disabled="creating">
            {{ creating ? '提交中…' : '确认登记' }}
          </button>
        </div>
      </form>
    </div>

    <footer class="page-foot">
      <span>共 {{ total }} 条{{ meta.name }}记录</span>
      <span v-if="errorMessage" class="error-text">{{ errorMessage }}</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

import {
  batchRunAction,
  corrosionBasisRows,
  corrosionPrerequisite,
  createEntry,
  downloadEntries,
  getBatchResult,
  listEntries,
  moduleMeta,
  retryBatch,
  runAction as applyAction,
} from '@/api/local-service'
import type { BatchRecord, EntryRow } from '@/data/types'

const props = defineProps<{ moduleKey: string }>()
const meta = moduleMeta(props.moduleKey)
const batchEnabled = props.moduleKey === 'cathodic'
const isCorrosion = props.moduleKey === 'corrosion'
const pointField = '保护点位'
const rows = ref<EntryRow[]>([])
const total = ref(0)
const errorMessage = ref('')
const filters = ref<Record<string, string>>({})
const filterFields = meta.fields.slice(0, 3)
const showCreate = ref(false)
const creating = ref(false)
const createValues = ref<Record<string, string>>({})
const selectedChecks = ref<number[]>([])
const batchRunning = ref(false)
const lastBatch = ref<BatchRecord | null>(null)
const stats = computed(() => [
  { label: meta.metrics[0], value: total.value },
  { label: meta.metrics[1], value: rows.value.filter((row) => row.status === meta.statuses[1]).length },
  {
    label: meta.metrics[2],
    value: rows.value.filter((row) => row.status === (meta.statuses.includes('已确认') ? '已确认' : meta.statuses[meta.statuses.length - 1])).length,
  },
])
const statusSummary = computed(() =>
  meta.statuses.map((status) => ({
    status,
    count: rows.value.filter((row) => String(row.status) === status).length,
  })),
)
const selectedIds = computed(() => new Set(selectedChecks.value))
const selectedCount = computed(() => selectedChecks.value.length)
const allVisibleSelected = computed(
  () => rows.value.length > 0 && rows.value.every((row) => selectedIds.value.has(Number(row.id))),
)

function toggleSelectAll(event: Event) {
  const checked = (event.target as HTMLInputElement).checked
  selectedChecks.value = checked ? rows.value.map((row) => Number(row.id)) : []
}

function prereqOf(row: EntryRow) {
  return corrosionPrerequisite(row)
}

function basisOf(row: EntryRow): EntryRow[] {
  return corrosionBasisRows(row)
}

function resetFilters() {
  filters.value = {}
  void reload()
}

async function exportRows() {
  errorMessage.value = ''
  try {
    await downloadEntries(meta.key, filters.value)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '导出失败'
  }
}

function openCreate() {
  createValues.value = Object.fromEntries(meta.fields.map((field) => [field, '']))
  errorMessage.value = ''
  showCreate.value = true
}

async function submitCreate() {
  creating.value = true
  errorMessage.value = ''
  try {
    const result = await createEntry(meta.key, createValues.value)
    if (!result.ok) throw new Error(result.message)
    showCreate.value = false
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '登记失败'
  } finally {
    creating.value = false
  }
}

async function runAction(action: string, row: EntryRow) {
  errorMessage.value = ''
  try {
    const result = await applyAction(meta.key, Number(row.id), action)
    if (!result.ok) throw new Error(result.message)
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '操作失败'
  }
}

async function submitBatch() {
  const ids = [...selectedIds.value]
  if (!ids.length || batchRunning.value) return
  batchRunning.value = true
  errorMessage.value = ''
  try {
    // 把重活让到计时任务里：点击处理只做轻量派发，万条记录下也不会长时间卡住主线程。
    const result = await new Promise<ReturnType<typeof batchRunAction>>((resolve, reject) => {
      window.setTimeout(() => {
        try {
          resolve(batchRunAction(meta.key, '确认记录', ids))
        } catch (error) {
          reject(error)
        }
      }, 0)
    })
    lastBatch.value = getBatchResult(result.batchId) ?? result
    await reload()
    // 已撤回、已确认的行不再保持勾选，只留下仍待处理的，便于直接按原批次重办。
    selectedChecks.value = ids.filter((id) => {
      const row = rows.value.find((item) => Number(item.id) === id)
      return row ? row.pending : true
    })
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '批量办理失败'
  } finally {
    batchRunning.value = false
  }
}

async function retryLastBatch() {
  if (!lastBatch.value || batchRunning.value) return
  batchRunning.value = true
  errorMessage.value = ''
  try {
    const result = await new Promise<ReturnType<typeof retryBatch>>((resolve, reject) => {
      window.setTimeout(() => {
        try {
          resolve(retryBatch(lastBatch.value!.batchId))
        } catch (error) {
          reject(error)
        }
      }, 0)
    })
    lastBatch.value = getBatchResult(result.batchId) ?? result
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '批次重办失败'
  } finally {
    batchRunning.value = false
  }
}

let requestNumber = 0
async function reload() {
  const current = ++requestNumber
  errorMessage.value = ''
  try {
    const payload = await listEntries(meta.key, filters.value)
    if (current !== requestNumber) return
    rows.value = payload.items
    total.value = payload.total
  } catch (error) {
    if (current === requestNumber) errorMessage.value = error instanceof Error ? error.message : '业务列表读取失败'
  }
}

onMounted(reload)
</script>
