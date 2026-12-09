import { MODULE_BY_KEY } from '@/data/modules'
import { getBatch, listBatches, resetBatches, saveBatch } from '@/data/batch-store'
import { allRows, listRows, resetRows, saveRows } from '@/data/local-store'
import type {
  ActionResult,
  BatchActionResult,
  BatchItemResult,
  BatchRecord,
  EntryRow,
  ModuleMeta,
  OverviewResult,
  PageResult,
} from '@/data/types'
import * as cathodicDomain from '@/domain/cathodic'
import * as corrosionDomain from '@/domain/corrosion'
import { domainFor } from '@/domain'

// 会写进数据的「往回走」动作：命中就把这条记录标成异常态，看板上能一眼看出来。
const NEGATIVE_ACTIONS = ['撤回', '撤销', '作废', '拒绝', '驳回', '停用', '忽略', '下线', '回滚']

export function moduleMeta(key: string): ModuleMeta {
  const meta = MODULE_BY_KEY.get(key)
  if (!meta) {
    throw new Error(`没有登记名为 ${key} 的业务模块`)
  }
  return meta
}

export function filterRows(rows: EntryRow[], filters: Record<string, string>): EntryRow[] {
  const pairs = Object.entries(filters).filter(([, value]) => value.trim() !== '')
  if (pairs.length === 0) {
    return rows
  }
  return rows.filter((row) =>
    pairs.every(([field, value]) => String(row[field] ?? '').includes(value.trim())),
  )
}

export function listEntries(key: string, filters: Record<string, string> = {}): PageResult {
  const matched = filterRows(listRows(key), filters)
  return { items: matched, total: matched.length, page: 1, size: matched.length }
}

export function createEntry(key: string, values: Record<string, string>): ActionResult {
  const meta = moduleMeta(key)
  const missing = domainFor(key).validate(values)
  if (missing.length) {
    return { ok: false, message: `缺少必填字段：${missing.join('、')}` }
  }
  const rows = listRows(key)
  const id = Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
  const entry: EntryRow = {
    id,
    ...Object.fromEntries(meta.fields.map((field) => [field, values[field]?.trim() ?? ''])),
    status: meta.statuses[0],
    pending: true,
    abnormal: false,
  }
  saveRows(key, [...rows, entry])
  return { ok: true, message: `${meta.entity}已登记` }
}

let batchSequence = 0

function nextBatchId(): string {
  batchSequence += 1
  return `batch-${Date.now().toString(36)}-${batchSequence}`
}

export function runAction(key: string, id: number, action: string): ActionResult {
  const meta = moduleMeta(key)
  const target = domainFor(key).actionTarget(action)
  if (!target) {
    return { ok: false, message: `${meta.entity}没有登记「${action}」这个动作` }
  }
  const rows = listRows(key)
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) {
    return { ok: false, message: `没有找到编号为 ${id} 的${meta.entity}` }
  }
  const hold = meta.hold
  if (hold && action === hold.action) {
    const link = rows[index][hold.match_field]
    if (!link || listRows(hold.source).some(row => row[hold.match_field] === link && row.status === hold.source_status)) {
      return { ok: false, message: hold.message }
    }
  }

  // 阴极保护确认：撤回终态不得被任何操作重新确认，已确认走幂等不重复提交。
  if (key === cathodicDomain.MODULE && action === cathodicDomain.OPERATION_TERM) {
    const plan = cathodicDomain.planConfirm(rows[index])
    if (plan.outcome === '已撤回') {
      return { ok: false, message: plan.message }
    }
    if (!plan.changed) {
      return { ok: true, message: plan.message }
    }
    const next = [...rows]
    next[index] = { ...rows[index], status: plan.target, pending: false, abnormal: false }
    saveRows(key, next)
    return { ok: true, message: `${meta.entity}已${action}，当前状态「${plan.target}」` }
  }

  // 腐蚀评估确认：必须凑齐同点位三条已办成的阴极保护读数，并固化当时实际使用的依据。
  if (key === corrosionDomain.MODULE && action === corrosionDomain.OPERATION_TERM) {
    const check = corrosionDomain.checkConfirmPrerequisite(rows[index], listRows(cathodicDomain.MODULE))
    if (!check.ok) {
      return { ok: false, message: check.message }
    }
    if (corrosionDomain.isConfirmed(rows[index])) {
      return { ok: true, message: check.message }
    }
    const updated: EntryRow = { ...rows[index], status: target, pending: false, abnormal: false }
    if (check.basisIds.length) {
      updated[corrosionDomain.BASIS_FIELD] = corrosionDomain.serializeBasisIds(check.basisIds)
    }
    const next = [...rows]
    next[index] = updated
    saveRows(key, next)
    return { ok: true, message: `${meta.entity}已${action}，当前状态「${target}」` }
  }

  const lastStatus = meta.statuses[meta.statuses.length - 1]
  const updated: EntryRow = {
    ...rows[index],
    status: target,
    pending: target !== lastStatus && target !== '已确认',
    abnormal: NEGATIVE_ACTIONS.some((verb) => action.startsWith(verb)),
  }
  const next = [...rows]
  next[index] = updated
  saveRows(key, next)
  return { ok: true, message: `${meta.entity}已${action}，当前状态「${target}」` }
}

function emptyBatchResult(
  meta: ModuleMeta,
  action: string,
  message: string,
  originBatchId?: string,
): BatchActionResult {
  return {
    ok: false,
    message,
    batchId: nextBatchId(),
    moduleKey: meta.key,
    action,
    originBatchId,
    createdAt: new Date().toISOString(),
    total: 0,
    succeeded: 0,
    pending: 0,
    withdrawn: 0,
    items: [],
  }
}

/**
 * 批量办理：一次读取、一次落盘。每条读数按当前真实状态给出
 * 办成 / 待处理 / 已撤回三种结局，已生效的确认重办时 changed=false，不重复提交。
 */
export function batchRunAction(
  key: string,
  action: string,
  rawIds: number[],
  options: { originBatchId?: string } = {},
): BatchActionResult {
  const meta = moduleMeta(key)
  const target = domainFor(key).actionTarget(action)
  if (!target) {
    return emptyBatchResult(meta, action, `${meta.entity}没有登记「${action}」这个动作`, options.originBatchId)
  }
  // 去重但保持勾选顺序，避免同一行在一批里被处理两次。
  const ids = [...new Set(rawIds.map((id) => Number(id)).filter((id) => Number.isFinite(id)))]
  if (!ids.length) {
    return emptyBatchResult(meta, action, '未勾选任何记录', options.originBatchId)
  }

  const rows = listRows(key)
  const byId = new Map(rows.map((row) => [Number(row.id), row]))
  const items: BatchItemResult[] = []

  if (key === cathodicDomain.MODULE && action === cathodicDomain.OPERATION_TERM) {
    const found: EntryRow[] = []
    const missing: BatchItemResult[] = []
    for (const id of ids) {
      const row = byId.get(id)
      if (!row) {
        missing.push({ id, outcome: '待处理', changed: false, message: `没有找到编号为 ${id} 的${meta.entity}` })
        continue
      }
      found.push(row)
    }
    const plan = cathodicDomain.planBatchConfirm(found)
    const itemById = new Map(plan.items.map((item) => [item.id, item]))
    // 严格按入参顺序回执：缺失 id 与找到的记录各自归位，避免打乱批次顺序。
    for (const id of ids) {
      const planned = itemById.get(id)
      if (planned) items.push(planned)
      else items.push(missing.find((item) => item.id === id)!)
    }
    if (plan.updates.size) {
      // 单次遍历 + 单次落盘，万条数据下也不会随勾选数量反复读写 localStorage。
      const next = rows.map((row) => plan.updates.get(Number(row.id)) ?? row)
      saveRows(key, next)
    }
    const record = persistBatch(meta, action, ids, items, plan.succeeded, plan.pending + missing.length, plan.withdrawn, options.originBatchId)
    return { ok: true, message: summarizeBatch(record), ...record }
  }

  // 其它模块的批量办理退化为逐条流转，结局统一折算成三态，保持批次回执结构一致。
  let succeeded = 0
  let pending = 0
  let withdrawn = 0
  for (const id of ids) {
    const current = listRows(key).find((row) => Number(row.id) === id)
    if (!current) {
      pending += 1
      items.push({ id, outcome: '待处理', changed: false, message: `没有找到编号为 ${id} 的${meta.entity}` })
      continue
    }
    const before = String(current.status)
    const result = runAction(key, id, action)
    const after = String(listRows(key).find((row) => Number(row.id) === id)?.status ?? before)
    const outcome = after === '已撤回' ? '已撤回' : after === target ? '办成' : '待处理'
    if (outcome === '办成') succeeded += 1
    else if (outcome === '已撤回') withdrawn += 1
    else pending += 1
    items.push({ id, outcome, changed: result.ok && after !== before, message: result.message })
  }
  const record = persistBatch(meta, action, ids, items, succeeded, pending, withdrawn, options.originBatchId)
  return { ok: pending + withdrawn === 0, message: summarizeBatch(record), ...record }
}

function summarizeBatch(record: BatchRecord): string {
  return `批次 ${record.batchId} 共 ${record.total} 条：办成 ${record.succeeded} 条，待处理 ${record.pending} 条，已撤回 ${record.withdrawn} 条`
}

function persistBatch(
  meta: ModuleMeta,
  action: string,
  ids: number[],
  items: BatchItemResult[],
  succeeded: number,
  pending: number,
  withdrawn: number,
  originBatchId?: string,
): BatchRecord {
  const record: BatchRecord = {
    batchId: nextBatchId(),
    moduleKey: meta.key,
    action,
    originBatchId,
    createdAt: new Date().toISOString(),
    total: ids.length,
    succeeded,
    pending,
    withdrawn,
    items,
  }
  return saveBatch(record)
}

/** 按原批次重新办理：只重放当时那批 id，已经生效的确认幂等跳过，不会重复提交。 */
export function retryBatch(batchId: string): BatchActionResult {
  const origin = getBatch(batchId)
  if (!origin) {
    const meta = MODULE_BY_KEY.get('cathodic')!
    return emptyBatchResult(meta, cathodicDomain.OPERATION_TERM, `没有找到批次 ${batchId}`)
  }
  const rootBatchId = origin.originBatchId ?? origin.batchId
  return batchRunAction(origin.moduleKey, origin.action, origin.items.map((item) => item.id), {
    originBatchId: rootBatchId,
  })
}

export function getBatchResult(batchId: string): BatchRecord | undefined {
  return getBatch(batchId)
}

export function listBatchResults(): BatchRecord[] {
  return listBatches()
}

export function resetModule(key: string): PageResult {
  resetRows(key)
  return listEntries(key)
}

/** 查回腐蚀评估确认时实际采用的阴极保护读数；依据缺失（被物理清掉）时只返回还在的记录。 */
export function corrosionBasisRows(row: EntryRow): EntryRow[] {
  const ids = corrosionDomain.parseBasisIds(row[corrosionDomain.BASIS_FIELD])
  if (!ids.length) return []
  const cathodicRows = listRows(cathodicDomain.MODULE)
  return ids
    .map((id) => cathodicRows.find((item) => Number(item.id) === id))
    .filter((item): item is EntryRow => Boolean(item))
}

/** 腐蚀评估列表的前置条件提示：同点位已有几条已确认读数，还差几条。 */
export function corrosionPrerequisite(row: EntryRow): { availableCount: number; required: number; point: string } {
  const readings = corrosionDomain.availableReadingsFor(row, listRows(cathodicDomain.MODULE))
  return {
    availableCount: readings.length,
    required: corrosionDomain.REQUIRED_CONFIRMED_READINGS,
    point: String(row[corrosionDomain.POINT_FIELD] ?? ''),
  }
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+@-]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

export function exportEntries(
  key: string,
  filters: Record<string, string> = {},
): { filename: string; content: string } {
  const meta = moduleMeta(key)
  const header = ['id', ...meta.fields, 'status']
  const lines = [header.map(csvCell).join(',')]
  for (const row of filterRows(listRows(key), filters)) {
    lines.push([row.id, ...meta.fields.map((field) => row[field] ?? ''), row.status].map(csvCell).join(','))
  }
  return { filename: `${meta.key}.csv`, content: `\uFEFF${lines.join('\n')}` }
}

export function downloadEntries(key: string, filters: Record<string, string> = {}): void {
  const { filename, content } = exportEntries(key, filters)
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

export function loadOverview(): OverviewResult {
  const rows = allRows()
  const modules = [...MODULE_BY_KEY.values()].map((meta) => {
    const entries = rows[meta.key] ?? []
    return {
      name: meta.name,
      created: entries.length,
      pending: entries.filter((row) => row.pending).length,
      abnormal: entries.filter((row) => row.abnormal).length,
    }
  })
  const cards = [
    { label: '业务模块', value: modules.length },
    { label: '登记总量', value: modules.reduce((sum, item) => sum + item.created, 0) },
    { label: '待处理', value: modules.reduce((sum, item) => sum + item.pending, 0) },
    { label: '异常量', value: modules.reduce((sum, item) => sum + item.abnormal, 0) },
  ]
  return { cards, modules }
}


export function getOverview() {
  const all = allRows()
  const segments = all['segment'] || []
  const findings = all['finding'] || []
  const repairs = all['repair'] || []
  const pendingFindings = findings.filter(f => f.pending).length
  const pendingRepairs = repairs.filter(r => r.pending).length
  return {
    totalSegments: segments.length,
    confirmedSegments: segments.filter(s => s.status === '已确认').length,
    pendingFindings,
    pendingRepairs,
  }
}

export { resetBatches }
