/** 工作台的记录、分页结果与操作回执。 */

export type EntryRow = {
  id: number
  status: string
  pending: boolean
  abnormal: boolean
  [field: string]: string | number | boolean
}

export type ModuleMeta = {
  key: string
  name: string
  entity: string
  desc: string
  fields: string[]
  statuses: string[]
  actions: string[]
  actionTargets: Record<string, string>
  hold?: { action: string; source: string; match_field: string; source_status: string; message: string } | null
  metrics: string[]
}

export type PageResult = {
  items: EntryRow[]
  total: number
  page: number
  size: number
}

export type ActionResult = {
  ok: boolean
  message: string
}

/** 批量办理时单条记录的实际结局：办成 / 仍待处理 / 已撤回。 */
export type BatchItemOutcome = '办成' | '待处理' | '已撤回'

export type BatchItemResult = {
  id: number
  outcome: BatchItemOutcome
  /** 本次调用是否真正改写了记录；已生效的确认重办时为 false，不会重复提交。 */
  changed: boolean
  message: string
}

/** 一次批量办理的持久化记录，刷新或重开浏览器后仍可按批次查回。 */
export type BatchRecord = {
  batchId: string
  moduleKey: string
  action: string
  /** 按原批次重新办理时，指向最初那一批的 batchId。 */
  originBatchId?: string
  createdAt: string
  total: number
  succeeded: number
  pending: number
  withdrawn: number
  items: BatchItemResult[]
}

export type BatchActionResult = ActionResult & BatchRecord

export type OverviewResult = {
  cards: { label: string; value: number }[]
  modules: { name: string; created: number; pending: number; abnormal: number }[]
}
