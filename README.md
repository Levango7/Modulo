# Modulo

> **本地优先的通用 agent 应用。** 你交一个目标，它给出计划、调用工具去办；产出不是一闪而过的聊天记录——是一屏随时在跑的东西。

## 三句话认识它

| | |
|---|---|
| **目标即委托** | 不用找按钮、记菜单。「把这个月的开销记上」「盯紧这个页面的变化」「把今天的会议记成要点」——说一句，它就拆出步骤一步步做下去，要动你的数据时会先问你一句。 |
| **界面即产出** | AI 的每个动作都落在一屏可排布的活界面上：55 种卡片即收即用，随手脱离成常驻小窗；数据在这台机器上，没有账号，断网也能用。 |
| **一切可扩展** | 技能、插件、MCP 工具随接随用；画布、命令、快捷键全部向 agent 开放——它不只是会用，还会替你布置这一屏。 |

**别人的 AI 给你一段答案，Modulo 给你一个替你跑着的工作台。**

> 定位以 [docs/PRODUCT.md](docs/PRODUCT.md) 为**唯一正本**（v0.4）。
> 「通用 agent 应用」的可验收判据（四条）与它们的**当前状态**见 `PRODUCT.md` §1.2 ——
> 其中两条（计划层、执行可追溯）尚未成立，别急着对外宣称"已经落地"。

![Modulo 工作台（起步页，1440 宽）](docs/assets/workbench-starter-1440.png)

## 让这一屏始终听话

对着既有实现（x-hub）的实机短板逐条定的目标；取舍与实测数据见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

| 差异点 | 意义 |
| --- | --- |
| **真响应式** | 12 列逻辑版面按容器宽度投影成 12 / 8 / 6 / 4 / 1 档，窄屏自动降档形态，绝不出现被截断的碎片卡 |
| **键盘可达** | 增 / 移 / 缩 / 切形态 / 删 / 撤销，全程键盘完成 |
| **可回退** | 50 步历史栈，拖拽与缩放各自成一条历史 |

## 布局引擎（已发布 npm）

布局投影是**纯函数、零框架依赖**（不 import vue、不碰 DOM），能脱离 UI 直接单测，已独立发布：

```bash
npm install @levango7/engine
```

```js
import { projectForWidth, emptyDoc } from '@levango7/engine'

const registry = [{
  id: 'clock', title: '时钟', defaultVariant: 'big',
  variants: [{ id: 'big', name: '大时钟', minW: 3, minH: 3, idealW: 4, idealH: 3 }],
}]
const doc = {
  ...emptyDoc(),
  items: [{ id: 'clock', variant: 'big', x: 0, y: 0, w: 4, h: 3 }],
}

// 390px 手机宽：自动降档，不产生碎片卡
const { rects } = projectForWidth(doc, registry, 390)
```

引擎保证五条不变量（只读、幂等、无重叠、尺寸充分、分区完整），每条都有属性测试守着。
完整 API 与两种消费方式（仓库内吃 `src/`、包外吃 `dist/`）见
[packages/engine/README.md](packages/engine/README.md)。

## 现在有什么

- **55 种卡片**：时钟 / 待办 / 便签 / 图表 / 监控 / 节假日 / 股票行情 / RSS …… 清单与逐批状态见 [docs/CARD-CATALOG.md](docs/CARD-CATALOG.md)；<!-- facts -->
- **工具面**：14 条内置工具 + 你自己接的 MCP 工具，走同一张注册表；写数据与外部访问默认逐次向你确认；
- **双形态同源**：网页端与桌面端（Tauri）共用同一套渲染与引擎；
- **浮窗**：卡片可以脱离工作台，变成桌面小窗常驻；
- **诚实边界**：工具执行链已能回看（每次调了什么、哪一步要过你点头、耗时多少）；计划层与产物模型还在建，现状逐条写在 `PRODUCT.md` §1.2；
- 版本与逐版摘要见 [CHANGELOG.md](CHANGELOG.md)。

## 开发

```bash
npm install
npm run dev        # 网页端
npm run tauri:dev  # 桌面端
npm test           # 单元 + 引擎属性测试
npm run typecheck
npm run verify     # 提交前的综合校验
```

E2E（Playwright）：`npm run test:e2e`。发布与签名口径见
[CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md) 与 `release-manifest.json`。
当前版本**尚未做 Windows 代码签名（Authenticode）**——安装时 SmartScreen 会提示「未知发布者」；
更新包另有 minisign 签名（应用内更新据此验签）。签名状态以政策页 Current status 段为准。

## 文档索引

| 文档 | 内容 |
| --- | --- |
| [docs/PRODUCT.md](docs/PRODUCT.md) | **产品定位的唯一正本**（v0.4）：定位、人物画像、非目标、成功指标；含「通用 agent 应用」四条判据与当前状态（§1.2） |
| [docs/design/AGENT-APP-PIVOT.md](docs/design/AGENT-APP-PIVOT.md) | 定位正本的**依据与判据**：四条判据的定义、切片判据（C1/C2/C3）、待裁决项 |
| [docs/design/](docs/design/README.md) | 设计四件套：信息架构、设计系统、功能规格（含验收判据） |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 架构与选型：投影模型、五条不变量、历史栈、渲染层取舍 |
| [docs/CARD-CATALOG.md](docs/CARD-CATALOG.md) | 卡片目录：55 种卡的形态矩阵与交付状态 <!-- facts --> |
| [CONTRIBUTING.md](CONTRIBUTING.md) | 参与开发：环境、测试、提交口径 |
| [docs/AGENT-COORD.md](docs/AGENT-COORD.md) | 多 agent 并行时的作业面协调约定（含 junction 陷阱说明） |

## 许可

[Apache-2.0](LICENSE)
