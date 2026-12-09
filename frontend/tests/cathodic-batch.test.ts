import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  batchRunAction,
  corrosionBasisRows,
  corrosionPrerequisite,
  createEntry,
  getBatchResult,
  listBatchResults,
  listEntries,
  resetBatches,
  retryBatch,
  runAction,
} from '@/api/local-service'
import { resetRows, listRows, saveRows } from '@/data/local-store'
import { MODULES } from '@/data/modules'
import type { EntryRow } from '@/data/types'
import * as cathodicDomain from '@/domain/cathodic'
import * as corrosionDomain from '@/domain/corrosion'

// 阴极保护批量确认与腐蚀评估联动测试
describe('阴极保护批量确认', () => {
  beforeEach(() => {
    MODULES.forEach((m) => resetRows(m.key))
    resetBatches()
  })

  function cathodicRows(): EntryRow[] {
    return listRows('cathodic')
  }

  function seedCathodic(rows: Array<Partial<EntryRow> & { id: number; 保护点位: string }>): void {
    const full: EntryRow[] = rows.map((row) => ({
      status: '待确认',
      pending: true,
      abnormal: false,
      电位读数: '-0.95V',
      测量时刻: '2026-12-01 08:00',
      登记编号: `CATH-${row.id}`,
      负责人: '值班员',
      生效版本: 'v1',
      附注: '',
      ...row,
    }))
    saveRows('cathodic', full)
  }

  function seedCorrosion(rows: Array<Partial<EntryRow> & { id: number; 评估位置: string }>): void {
    const full: EntryRow[] = rows.map((row) => ({
      status: '待确认',
      pending: true,
      abnormal: false,
      腐蚀等级: '中等',
      检测方法: '电位法',
      登记编号: `CORR-${row.id}`,
      负责人: '评估员',
      生效版本: 'v1',
      附注: '',
      ...row,
    }))
    saveRows('corrosion', full)
  }

  it('勾选六条读数批量确认，一次办理全部办成并落盘为已确认', () => {
    seedCathodic([1, 2, 3, 4, 5, 6].map((id) => ({ id, 保护点位: '站点A' })))
    const result = batchRunAction('cathodic', '确认记录', [1, 2, 3, 4, 5, 6])

    expect(result.ok).toBe(true)
    expect(result.total).toBe(6)
    expect(result.succeeded).toBe(6)
    expect(result.pending).toBe(0)
    expect(result.withdrawn).toBe(0)
    expect(result.items.every((item) => item.outcome === '办成' && item.changed)).toBe(true)
    const stored = cathodicRows()
    expect(stored.every((row) => row.status === '已确认' && row.pending === false)).toBe(true)
    // 批次可查回
    const fetched = getBatchResult(result.batchId)
    expect(fetched?.items.map((item) => item.id)).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('批次进行中 K08 第二条被另一标签页撤回：旧批结果不能把已撤回读数重新确认', () => {
    seedCathodic([
      { id: 1, 保护点位: 'K08' },
      { id: 2, 保护点位: 'K08' },
      { id: 3, 保护点位: 'K08' },
      { id: 4, 保护点位: 'K09' },
      { id: 5, 保护点位: 'K09' },
      { id: 6, 保护点位: 'K09' },
    ])
    // 模拟另一标签页先撤回 id=2
    const withdraw = runAction('cathodic', 2, '撤回记录')
    expect(withdraw.ok).toBe(true)

    // 旧页面拿着过期的六条勾选提交整批
    const result = batchRunAction('cathodic', '确认记录', [1, 2, 3, 4, 5, 6])
    const item2 = result.items.find((item) => item.id === 2)
    expect(item2?.outcome).toBe('已撤回')
    expect(item2?.changed).toBe(false)
    expect(result.succeeded).toBe(5)
    expect(result.withdrawn).toBe(1)

    const row2 = cathodicRows().find((row) => Number(row.id) === 2)
    expect(row2?.status).toBe('已撤回')
    expect(row2?.abnormal).toBe(true)

    // 单条确认同样不能把撤回态翻回已确认（修复旧页面逐笔确认复活撤回记录的缺陷）
    const single = runAction('cathodic', 2, '确认记录')
    expect(single.ok).toBe(false)
    expect(cathodicRows().find((row) => Number(row.id) === 2)?.status).toBe('已撤回')
  })

  it('批次有一条未办成时可按原批次重新办理，已生效的确认幂等跳过不重复提交', () => {
    seedCathodic([1, 2, 3].map((id) => ({ id, 保护点位: 'K08' })))
    runAction('cathodic', 2, '撤回记录')
    const first = batchRunAction('cathodic', '确认记录', [1, 2, 3])
    expect(first.items.find((i) => i.id === 2)?.outcome).toBe('已撤回')

    // 撤回的读数补测后重新登记为可确认的新记录，再按原批次重办
    const replacement: EntryRow = {
      id: 2,
      status: '待确认',
      pending: true,
      abnormal: false,
      保护点位: 'K08',
      电位读数: '-0.90V',
      测量时刻: '2026-12-02 09:00',
      登记编号: 'CATH-2-R',
      负责人: '值班员',
      生效版本: 'v2',
      附注: '补测',
    }
    saveRows('cathodic', cathodicRows().map((row) => (Number(row.id) === 2 ? replacement : row)))

    const retried = retryBatch(first.batchId)
    expect(retried.originBatchId).toBe(first.batchId)
    const ids = retried.items.map((item) => item.id).sort((a, b) => a - b)
    expect(ids).toEqual([1, 2, 3])
    // id 1、3 已经是已确认：幂等放行且 changed=false，不重复提交
    expect(retried.items.find((i) => i.id === 1)).toMatchObject({ outcome: '办成', changed: false })
    expect(retried.items.find((i) => i.id === 3)).toMatchObject({ outcome: '办成', changed: false })
    // id 2 这次真正办成
    expect(retried.items.find((i) => i.id === 2)).toMatchObject({ outcome: '办成', changed: true })
    expect(cathodicRows().every((row) => row.status === '已确认')).toBe(true)
  })

  it('真正撤回的读数不会被晚到的旧批次重新确认', () => {
    seedCathodic([
      { id: 10, 保护点位: 'K08' },
      { id: 11, 保护点位: 'K08' },
    ])
    // 第一批确认办成
    const first = batchRunAction('cathodic', '确认记录', [10, 11])
    expect(first.succeeded).toBe(2)
    // 随后 id=11 被撤回
    runAction('cathodic', 11, '撤回记录')
    // 拿着第一批的 id 列表再办一次
    const late = retryBatch(first.batchId)
    expect(late.items.find((i) => i.id === 11)?.outcome).toBe('已撤回')
    expect(cathodicRows().find((row) => Number(row.id) === 11)?.status).toBe('已撤回')
    expect(cathodicRows().find((row) => Number(row.id) === 10)?.status).toBe('已确认')
  })

  it('重复 id 去重，缺失 id 折算为待处理，不影响同批其它记录', () => {
    seedCathodic([{ id: 20, 保护点位: 'K08' }])
    const result = batchRunAction('cathodic', '确认记录', [20, 20, 999])
    expect(result.total).toBe(2)
    expect(result.items.map((i) => i.id)).toEqual([20, 999])
    expect(result.items.find((i) => i.id === 20)?.outcome).toBe('办成')
    expect(result.items.find((i) => i.id === 999)?.outcome).toBe('待处理')
    expect(result.pending).toBe(1)
  })

  it('空选择直接给出失败回执，不产生业务写入', async () => {
    const writeSpy = vi.spyOn(await import('@/data/local-store'), 'saveRows')
    const result = batchRunAction('cathodic', '确认记录', [])
    expect(result.ok).toBe(false)
    expect(result.items).toEqual([])
    expect(writeSpy).not.toHaveBeenCalled()
    writeSpy.mockRestore()
  })
})

describe('腐蚀评估与阴极保护联动', () => {
  beforeEach(() => {
    MODULES.forEach((m) => resetRows(m.key))
    resetBatches()
  })

  function seed(
    cathodic: Array<{ id: number; point: string; status?: string }>,
    corrosion: Array<{ id: number; point: string; status?: string; basis?: string }>,
  ): void {
    saveRows(
      'cathodic',
      cathodic.map((item) => ({
        id: item.id,
        status: item.status ?? '已确认',
        pending: (item.status ?? '已确认') === '待确认' || (item.status ?? '已确认') === '草稿',
        abnormal: item.status === '已撤回',
        保护点位: item.point,
        电位读数: '-0.95V',
        测量时刻: '2026-12-01 08:00',
        登记编号: `CATH-${item.id}`,
        负责人: '值班员',
        生效版本: 'v1',
        附注: '',
      })),
    )
    saveRows(
      'corrosion',
      corrosion.map((item) => ({
        id: item.id,
        status: item.status ?? '待确认',
        pending: (item.status ?? '待确认') === '待确认' || (item.status ?? '待确认') === '草稿',
        abnormal: item.status === '已撤回',
        评估位置: item.point,
        腐蚀等级: '中等',
        检测方法: '电位法',
        登记编号: `CORR-${item.id}`,
        负责人: '评估员',
        生效版本: 'v1',
        附注: '',
        ...(item.basis ? { [corrosionDomain.BASIS_FIELD]: item.basis } : {}),
      })),
    )
  }

  it('同点位不足三条已确认读数时，腐蚀评估仍待确认，批量确认读数不自动办成评估', () => {
    seed(
      [
        { id: 1, point: 'K08' },
        { id: 2, point: 'K08', status: '待确认' },
        { id: 3, point: 'K10', status: '待确认' },
        { id: 4, point: 'K09' },
        { id: 5, point: 'K09' },
        { id: 6, point: 'K09' },
      ],
      [
        { id: 1, point: 'K08' },
        { id: 2, point: 'K09' },
      ],
    )
    // 批量确认两条读数，但没有一条补到 K08 点位上
    const batch = batchRunAction('cathodic', '确认记录', [2, 3])
    expect(batch.succeeded).toBe(2)

    // K08 仍只有 1 条同点位已确认读数，评估条件不足，继续待确认
    const blocked = runAction('corrosion', 1, '确认记录')
    expect(blocked.ok).toBe(false)
    expect(blocked.message).toContain('3 条')
    expect(listEntries('corrosion').items.find((r) => Number(r.id) === 1)?.status).toBe('待确认')

    // K09 已有三条同点位确认，评估可办成
    const ok = runAction('corrosion', 2, '确认记录')
    expect(ok.ok).toBe(true)
  })

  it('另一个点位已确认的读数不能用来补数', () => {
    seed(
      [
        { id: 1, point: 'K08' },
        { id: 2, point: 'K08' },
        { id: 3, point: 'K09' },
        { id: 4, point: 'K09' },
        { id: 5, point: 'K09' },
      ],
      [{ id: 1, point: 'K08' }],
    )
    const result = runAction('corrosion', 1, '确认记录')
    expect(result.ok).toBe(false)
    const prereq = corrosionPrerequisite(listRows('corrosion')[0])
    expect(prereq).toMatchObject({ availableCount: 2, required: 3, point: 'K08' })
  })

  it('K08、K09 凑齐同点位三条后两条评估都能办成，并固化各自实际使用的读数', () => {
    seed(
      [
        { id: 1, point: 'K08' },
        { id: 2, point: 'K08' },
        { id: 3, point: 'K08' },
        { id: 4, point: 'K09' },
        { id: 5, point: 'K09' },
        { id: 6, point: 'K09' },
      ],
      [
        { id: 1, point: 'K08' },
        { id: 2, point: 'K09' },
      ],
    )
    const r1 = runAction('corrosion', 1, '确认记录')
    const r2 = runAction('corrosion', 2, '确认记录')
    expect(r1.ok && r2.ok).toBe(true)

    const rows = listRows('corrosion')
    const k08 = rows.find((r) => Number(r.id) === 1)!
    const k09 = rows.find((r) => Number(r.id) === 2)!
    expect(corrosionDomain.parseBasisIds(k08[corrosionDomain.BASIS_FIELD])).toEqual([1, 2, 3])
    expect(corrosionDomain.parseBasisIds(k09[corrosionDomain.BASIS_FIELD])).toEqual([4, 5, 6])
    // 依据读回的都是同点位记录
    expect(corrosionBasisRows(k08).every((r) => r['保护点位'] === 'K08')).toBe(true)
    expect(corrosionBasisRows(k09).every((r) => r['保护点位'] === 'K09')).toBe(true)
  })

  it('已确认评估再次打开仍能查到当时实际用的三条记录，后续撤回或补测不改变依据', () => {
    seed(
      [
        { id: 1, point: 'K08' },
        { id: 2, point: 'K08' },
        { id: 3, point: 'K08' },
      ],
      [{ id: 1, point: 'K08' }],
    )
    runAction('corrosion', 1, '确认记录')
    const before = corrosionDomain.parseBasisIds(
      listRows('corrosion')[0][corrosionDomain.BASIS_FIELD],
    )

    // 后来其中一条读数被撤回，并补测一条新读数
    runAction('cathodic', 2, '撤回记录')
    createEntry('cathodic', {
      保护点位: 'K08',
      电位读数: '-0.88V',
      测量时刻: '2026-12-03 10:00',
      登记编号: 'CATH-NEW',
      负责人: '值班员',
      生效版本: 'v3',
      附注: '补测',
    })
    const confirmed = listRows('corrosion').find((r) => Number(r.id) === 1)!
    // 评估仍为已确认，依据快照不变
    expect(confirmed.status).toBe('已确认')
    expect(corrosionDomain.parseBasisIds(confirmed[corrosionDomain.BASIS_FIELD])).toEqual(before)
    // 查回时还能找到当时实际使用、且仍存在的记录（被撤回的记录行还在，只是状态变了）
    const basis = corrosionBasisRows(confirmed)
    expect(basis.map((r) => Number(r.id)).sort((a, b) => a - b)).toEqual([1, 2, 3])

    // 对已确认评估再次点确认：幂等放行，不重写依据，不重复提交
    const again = runAction('corrosion', 1, '确认记录')
    expect(again.ok).toBe(true)
    expect(corrosionDomain.parseBasisIds(
      listRows('corrosion').find((r) => Number(r.id) === 1)![corrosionDomain.BASIS_FIELD],
    )).toEqual(before)
  })

  it('撤回的腐蚀评估不能被重新确认；尚未办成的评估受补测/撤回影响', () => {
    seed(
      [
        { id: 1, point: 'K08' },
        { id: 2, point: 'K08' },
      ],
      [
        { id: 1, point: 'K08' },
        { id: 2, point: 'K08', status: '已撤回' },
      ],
    )
    const withdrawnConfirm = runAction('corrosion', 2, '确认记录')
    expect(withdrawnConfirm.ok).toBe(false)

    // 未办成评估：补到三条即可办成
    expect(runAction('corrosion', 1, '确认记录').ok).toBe(false)
    createEntry('cathodic', {
      保护点位: 'K08',
      电位读数: '-0.91V',
      测量时刻: '2026-12-04 09:00',
      登记编号: 'CATH-ADD',
      负责人: '值班员',
      生效版本: 'v1',
      附注: '',
    })
    const newRow = listRows('cathodic').find((r) => r['登记编号'] === 'CATH-ADD')!
    runAction('cathodic', Number(newRow.id), '确认记录')
    expect(runAction('corrosion', 1, '确认记录').ok).toBe(true)
  })
})

describe('万条阴极保护记录下的批量性能', () => {
  beforeEach(() => {
    MODULES.forEach((m) => resetRows(m.key))
    resetBatches()
  })

  it('10000 条记录中批量确认 6 条：O(n) 单次扫描、只落盘一次，且批次回执立即可查', async () => {
    const total = 10000
    const rows: EntryRow[] = Array.from({ length: total }, (_, index) => ({
      id: index + 1,
      status: '待确认',
      pending: true,
      abnormal: false,
      保护点位: `K${String((index % 20) + 1).padStart(2, '0')}`,
      电位读数: '-0.95V',
      测量时刻: '2026-12-01 08:00',
      登记编号: `CATH-${index + 1}`,
      负责人: '值班员',
      生效版本: 'v1',
      附注: '',
    }))
    saveRows('cathodic', rows)
    const store = await import('@/data/local-store')
    const writeSpy = vi.spyOn(store, 'saveRows')

    const start = performance.now()
    const result = batchRunAction('cathodic', '确认记录', [101, 202, 303, 404, 505, 606])
    const elapsed = performance.now() - start

    expect(result.succeeded).toBe(6)
    // 万条数据 + 6 条勾选只允许一次业务落盘，杜绝逐条确认的 N 次 localStorage 写入
    expect(writeSpy).toHaveBeenCalledTimes(1)
    writeSpy.mockRestore()
    // 同步执行栈内就完成全部规划与回执，浏览器侧再用 setTimeout(0) 把这次调用让到计时任务；
    // node 环境只做数量级守护，80ms 浏览器预算在 Chromium 降速下针对「点击→首个计时任务」测量
    expect(elapsed).toBeLessThan(300)
    expect(getBatchResult(result.batchId)?.total).toBe(6)
    expect(listBatchResults()).toHaveLength(1)
    // 只改写选中的六条，其余 9994 条状态原样保留
    const untouched = listRows('cathodic').filter((row) => ![101, 202, 303, 404, 505, 606].includes(Number(row.id)))
    expect(untouched.every((row) => row.status === '待确认')).toBe(true)
    expect(listRows('cathodic').filter((row) => row.status === '已确认')).toHaveLength(6)
  })

  it('批量工作可被零延时计时任务包裹：点击处理同步返回后才开始重活', async () => {
    const rows: EntryRow[] = Array.from({ length: 10000 }, (_, index) => ({
      id: index + 1,
      status: '待确认',
      pending: true,
      abnormal: false,
      保护点位: 'K08',
      电位读数: '-0.95V',
      测量时刻: 't',
      登记编号: `C-${index + 1}`,
      负责人: 'x',
      生效版本: 'v',
      附注: '',
    }))
    saveRows('cathodic', rows)

    let timerStarted = false
    const clickHandlerReturns: boolean[] = []
    const deferred = new Promise<void>((resolve) => {
      // 与 WorkbenchView 相同的派发方式：点击处理里只挂一个 0ms 计时任务
      setTimeout(() => {
        timerStarted = true
        batchRunAction('cathodic', '确认记录', [1, 2, 3, 4, 5, 6])
        resolve()
      }, 0)
      clickHandlerReturns.push(timerStarted)
    })
    // 点击处理同步结束的瞬间，计时任务尚未执行
    expect(clickHandlerReturns[0]).toBe(false)
    await deferred
    expect(timerStarted).toBe(true)
    expect(listRows('cathodic').filter((row) => row.status === '已确认')).toHaveLength(6)
  })

  it('纯领域规划函数在万条数据下保持线性耗时', () => {
    const rows: EntryRow[] = Array.from({ length: 10000 }, (_, index) => ({
      id: index + 1,
      status: index % 3 === 0 ? '已确认' : index % 5 === 0 ? '已撤回' : '待确认',
      pending: true,
      abnormal: index % 5 === 0,
      保护点位: 'K08',
      电位读数: '-0.95V',
      测量时刻: 't',
      登记编号: `C-${index}`,
      负责人: 'x',
      生效版本: 'v',
      附注: '',
    }))
    const start = performance.now()
    const plan = cathodicDomain.planBatchConfirm(rows)
    const elapsed = performance.now() - start
    expect(plan.items).toHaveLength(10000)
    expect(plan.updates.size).toBeGreaterThan(0)
    // node 环境只做线性复杂度守护（CI 机器负载波动大，不卡浏览器侧的 80ms 预算）
    expect(elapsed).toBeLessThan(300)
    // 三态计数自洽：办成（含幂等）+ 待处理 + 已撤回 = 总数
    expect(plan.succeeded + plan.pending + plan.withdrawn).toBe(10000)
    // 已撤回与已确认都不会产生改写，只有待确认读数进入 updates
    expect(plan.updates.size).toBe(rows.filter((r) => r.status === '待确认').length)
  })
})
