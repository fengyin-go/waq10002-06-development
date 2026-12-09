import type { ActionResult, EntryRow } from '@/data/types'
import { confirmedReadingsAtPoint } from './cathodic'

export const MODULE = 'corrosion'
export const ENTITY = '腐蚀评估'
export const NAME = '腐蚀评估'
export const OPERATION_TERM = "确认记录"
export const FIELDS = ["评估位置", "腐蚀等级", "检测方法", "登记编号", "负责人", "生效版本", "附注"]
export const REQUIRED_FIELDS = ["评估位置", "腐蚀等级", "检测方法"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"确认记录": "已确认", "提交确认": "待确认", "撤回记录": "已撤回"}

/** 评估位置字段，与阴极保护的「保护点位」按同一文字匹配。 */
export const POINT_FIELD = '评估位置'
export const CONFIRMED_STATUS = '已确认'
export const WITHDRAWN_STATUS = '已撤回'
/** 一条腐蚀评估办成所需的同点位已确认阴极保护读数数量。 */
export const REQUIRED_CONFIRMED_READINGS = 3
/** 依据快照存放在评估记录上的字段名，保存当时实际采用的读数 id。 */
export const BASIS_FIELD = '确认依据'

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

/** 取某评估位置当前可用于办理的同点位已确认读数；其它点位的读数不能用来补数。 */
export function availableReadingsFor(row: EntryRow, cathodicRows: EntryRow[]): EntryRow[] {
  return confirmedReadingsAtPoint(cathodicRows, String(row[POINT_FIELD] ?? ''))
}

/**
 * 确认腐蚀评估的前置校验：必须凑齐同点位的三条已办成阴极保护读数。
 * 已确认的评估再次办理直接幂等放行，并保住原先的依据快照。
 */
export function checkConfirmPrerequisite(
  row: EntryRow,
  cathodicRows: EntryRow[],
): ActionResult & { basisIds: number[]; availableCount: number } {
  if (isWithdrawn(row)) {
    return {
      ok: false,
      basisIds: [],
      availableCount: availableReadingsFor(row, cathodicRows).length,
      message: `评估 ${row.id} 已撤回，不能再确认`,
    }
  }
  const basisIds = parseBasisIds(row[BASIS_FIELD])
  if (isConfirmed(row)) {
    return {
      ok: true,
      basisIds,
      availableCount: availableReadingsFor(row, cathodicRows).length,
      message: `评估 ${row.id} 已确认，无需重复提交`,
    }
  }
  const readings = availableReadingsFor(row, cathodicRows)
  if (readings.length < REQUIRED_CONFIRMED_READINGS) {
    return {
      ok: false,
      basisIds: [],
      availableCount: readings.length,
      message: `同点位「${row[POINT_FIELD] ?? ''}」只有 ${readings.length} 条已确认阴极保护读数，需凑齐 ${REQUIRED_CONFIRMED_READINGS} 条才能确认评估`,
    }
  }
  return {
    ok: true,
    basisIds: readings.slice(0, REQUIRED_CONFIRMED_READINGS).map((item) => Number(item.id)),
    availableCount: readings.length,
    message: `评估 ${row.id} 可确认`,
  }
}

/** 依据以 JSON 字符串落盘；读不出来时返回空数组，不影响其它字段。 */
export function parseBasisIds(value: unknown): number[] {
  if (typeof value !== 'string' || value.trim() === '') return []
  try {
    const parsed: unknown = JSON.parse(value)
    if (!Array.isArray(parsed)) return []
    return parsed.map((item) => Number(item)).filter((item) => Number.isFinite(item))
  } catch {
    return []
  }
}

export function serializeBasisIds(ids: number[]): string {
  return JSON.stringify(ids)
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
