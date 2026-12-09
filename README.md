# 管线巡检台

巡检班组沿管线路线记录隐患点，按区段核对巡检完成状态。

界面使用 Vue 3 + Vite + TypeScript。业务数据由
`frontend/src/data/` 下的本地数据层提供：首次打开用示例数据播种，之后的登记、筛选与状态流转
结果都持久化在浏览器 `localStorage` 里，刷新或重开浏览器都还在。dev server 已关掉自动打开页面，
启动后按终端打印的地址手工打开。

## 目录结构

```text
.
├── frontend/                 Vue 3 + Vite + TypeScript 前端（唯一运行单元）
│   ├── src/views/WorkbenchView.vue|tsx  全部模块共享工作台
│   ├── src/domain/           每个模块独立数据计算与状态逻辑
│   ├── src/api/local-service.ts   本地数据服务：列表、筛选、动作流转、导出
│   ├── src/data/             模块元数据 / 示例数据 / localStorage 持久化
│   └── vite.config.ts        dev server 配置（open: false，无 /api 代理）
├── .gitignore
└── docker-compose.yml
```

## 启动

```bash
cd frontend
npm ci
npm run dev
```

前端默认监听 `http://127.0.0.1:5173/`，dev server 不会自动打开浏览器，需要自己访问。

生产构建：

```bash
cd frontend
npm run build
```

## 业务模块

| 模块 | 目录 | 业务对象 | 主要字段 |
| --- | --- | --- | --- |
| 管线区段 | `segment` | 管线区段 | 区段编号、起点桩号、终点桩号 |
| 巡检路线 | `patrol` | 巡检路线 | 路线名称、覆盖区段、巡检频次 |
| 隐患记录 | `finding` | 隐患记录 | 隐患类型、发现时刻、所在桩号 |
| 泄漏检测 | `leak` | 泄漏检测 | 检测方式、浓度读数、检测时刻 |
| 压力记录 | `pressure` | 压力记录 | 压力数值、记录桩号、记录时刻 |
| 腐蚀评估 | `corrosion` | 腐蚀评估 | 评估位置、腐蚀等级、检测方法 |
| 维修登记 | `repair` | 维修登记 | 维修编号、维修内容、下达时刻 |
| 阴极保护 | `cathodic` | 阴极保护 | 保护点位、电位读数、测量时刻 |
| 阀门台账 | `valve` | 阀门台账 | 阀门编号、开关状态、所在桩号 |
| 标志桩 | `marker` | 标志桩 | 桩号名称、桩体类型、埋设位置 |
| 穿越记录 | `crossing` | 穿越记录 | 穿越类型、穿越位置、防护措施 |
| 廊道巡查 | `rightofway` | 廊道巡查 | 巡查段落、侵占类型、发现时刻 |
| 涂层检测 | `coating` | 涂层检测 | 检测段落、涂层类型、破损程度 |
| 清管记录 | `pigging` | 清管记录 | 清管器编号、收发站名称、运行时刻 |
| 应急演练 | `drill` | 应急演练 | 演练主题、参与班组、演练日期 |
| 作业许可 | `permit` | 作业许可 | 许可编号、作业内容、有效期至 |
| 承包商日志 | `contractor` | 承包商日志 | 承包商名称、工作内容、施工日期 |
| 班组交接 | `turnover` | 班组交接 | 交班人员、接班人员、交接地点 |

## 约定

- 所有模块共享 `frontend/src/views/WorkbenchView.vue|tsx`，读写统一走
  `frontend/src/api/local-service.ts`。
- 字段、状态、动作与流转目标集中在 `frontend/src/data/modules.ts`；示例数据在
  `frontend/src/data/seed.ts`。
- 状态流转由 `local-service.ts` 统一落盘，模块级字段校验和动作规则在
  `frontend/src/domain/<模块>.ts`，共享页面不写业务判断。
- 想回到初始数据：清掉浏览器里 `pipeline-patrol:entries` 这一项，或调用 `resetModule(模块)`。

## 阴极保护批量确认与腐蚀评估联动

值班员交接前可在阴极保护列表整组勾选读数，一次点击「批量确认记录」整批办理：

- 批量办理走 `local-service.ts` 的 `batchRunAction`，一次读取、一次落盘；每条读数按当前
  真实状态回执为「办成 / 待处理 / 已撤回」，批次记录持久化在 `pipeline-patrol:batches`，
  刷新后仍可用 `getBatchResult` / `retryBatch` 查回或按原批次重新办理。
- 「已撤回」是终态：另一标签页撤回的读数，不会被旧页面迟到的批量或逐笔确认重新翻回
  已确认；「已确认」重办时幂等放行（`changed=false`），不会重复提交。
- 万条记录下界面把批量工作让到零延时计时任务里执行，点击处理本身只做轻量派发；服务层
  对勾选集合去重、单次 `O(n)` 扫描并只写一次 localStorage。
- 腐蚀评估确认要求同点位（评估位置 = 保护点位）已有三条已确认阴极保护读数，其它点位的
  读数不能补数；条件不足时评估保持待确认。办成时把实际使用的三条读数 id 固化到评估记录的
  「确认依据」字段，之后的补测或撤回只影响尚未办成的评估，已确认评估的依据快照不变。
