import type { BatchItemOutcome, BatchItemResult, EntryRow } from '@/data/types'

export const MODULE = 'cathodic'
export const ENTITY = '阴极保护'
export const NAME = '阴极保护'
export const OPERATION_TERM = "确认记录"
export const FIELDS = ["保护点位", "电位读数", "测量时刻", "登记编号", "负责人", "生效版本", "附注"]
export const REQUIRED_FIELDS = ["保护点位", "电位读数", "测量时刻"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"确认记录": "已确认", "提交确认": "待确认", "撤回记录": "已撤回"}

/** 点位与读数挂接的字段名：阴极保护用「保护点位」，腐蚀评估用「评估位置」。 */
export const POINT_FIELD = '保护点位'
export const CONFIRMED_STATUS = '已确认'
export const WITHDRAWN_STATUS = '已撤回'

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function isConfirmed(row: EntryRow): boolean {
  return row.status === CONFIRMED_STATUS
}

export function isWithdrawn(row: EntryRow): boolean {
  return row.status === WITHDRAWN_STATUS
}

/** 撤回是终态：任何旧批次的迟到结果都不能把它重新确认。 */
export function canConfirm(row: EntryRow): boolean {
  return !isWithdrawn(row) && !isConfirmed(row)
}

/**
 * 单条「确认记录」的纯函数判定，不做任何落盘：
 * - 已撤回：拒绝，撤回终态优先，旧结果不得重新确认；
 * - 已确认：幂等放行，但 changed=false，不会重复提交；
 * - 草稿 / 待确认：办成，真正改写为已确认。
 */
export function planConfirm(row: EntryRow): { target: string; outcome: BatchItemOutcome; changed: boolean; message: string } {
  if (isWithdrawn(row)) {
    return {
      target: WITHDRAWN_STATUS,
      outcome: '已撤回',
      changed: false,
      message: `读数 ${row.id} 已撤回，不能再确认`,
    }
  }
  if (isConfirmed(row)) {
    return {
      target: CONFIRMED_STATUS,
      outcome: '办成',
      changed: false,
      message: `读数 ${row.id} 已确认，无需重复提交`,
    }
  }
  return {
    target: CONFIRMED_STATUS,
    outcome: '办成',
    changed: true,
    message: `读数 ${row.id} 已确认`,
  }
}

/** 规划整批读数的结局，同时给出需要落盘的行（只包含真正发生状态变更的记录）。 */
export function planBatchConfirm(rows: EntryRow[]): {
  items: BatchItemResult[]
  updates: Map<number, EntryRow>
  succeeded: number
  pending: number
  withdrawn: number
} {
  const items: BatchItemResult[] = []
  const updates = new Map<number, EntryRow>()
  let succeeded = 0
  let pending = 0
  let withdrawn = 0
  for (const row of rows) {
    const plan = planConfirm(row)
    if (plan.outcome === '办成') succeeded += 1
    else if (plan.outcome === '待处理') pending += 1
    else withdrawn += 1
    if (plan.changed) {
      updates.set(Number(row.id), { ...row, status: plan.target, pending: false, abnormal: false })
    }
    items.push({ id: Number(row.id), outcome: plan.outcome, changed: plan.changed, message: plan.message })
  }
  return { items, updates, succeeded, pending, withdrawn }
}

/** 同点位、当前真正处于已确认状态的读数；只供腐蚀评估按点位取数。 */
export function confirmedReadingsAtPoint(rows: EntryRow[], point: string): EntryRow[] {
  const target = String(point ?? '').trim()
  if (!target) return []
  return rows
    .filter((row) => isConfirmed(row) && String(row[POINT_FIELD] ?? '') === target)
    .sort((a, b) => Number(a.id) - Number(b.id))
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}
