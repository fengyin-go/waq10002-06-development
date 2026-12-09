import type { BatchRecord } from './types'

// 批量办理记录单独持久化，不挤占业务条目存储；刷新、换标签页回来仍能按批次查回。
const STORAGE_KEY = 'pipeline-patrol:batches'

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function readStorage(): BatchRecord[] {
  if (typeof window === 'undefined' || !window.localStorage) {
    return cache ?? []
  }
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as BatchRecord[]) : []
  } catch {
    return []
  }
}

let cache: BatchRecord[] | null = null

export function listBatches(): BatchRecord[] {
  if (cache === null) {
    cache = readStorage()
  }
  return cache
}

export function saveBatch(record: BatchRecord): BatchRecord {
  const stored = clone(record)
  const next = [stored, ...listBatches().filter((item) => item.batchId !== record.batchId)]
  cache = next
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  }
  return stored
}

export function getBatch(batchId: string): BatchRecord | undefined {
  return listBatches().find((item) => item.batchId === batchId)
}

export function resetBatches(): void {
  cache = []
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.removeItem(STORAGE_KEY)
  }
}

export function batchStorageKey(): string {
  return STORAGE_KEY
}
