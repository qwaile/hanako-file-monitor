# File Monitor — Hanako 文件变更可视化插件

实时监控 Hanako 对文件的修改，在页面/侧栏中可视化展示所有文件变更事件。

## 功能

- **实时监控**：自动监听 Hanako 工作目录下的所有文件变更
- **可视化展示**：在 `文件监控` 页面或侧栏 Widget 中，以时间线方式展示新增、修改、删除、重命名事件
- **事件过滤**：按事件类型（全部/修改/新增/删除/重命名）筛选
- **实时推送**：通过 SSE 实时推送新事件，无需手动刷新
- **统计概览**：显示各类事件数量和最近活跃度
- **Agent 可查询**：Agent 可以通过 EventBus 查询文件变更历史和统计

## 安装

1. 将 `file-monitor/` 整个文件夹（或压缩为 `file-monitor.zip`）拖入 Hanako → 设置 → 插件 → 安装区
2. 安装后，页面顶栏会出现「文件监控」标签页；侧栏会出现「监控」Widget
3. 点击即可查看实时的文件变更记录

## 页面结构

- **文件监控（Page）**：完整的文件变更监控页面，包含统计、过滤器、事件列表
- **监控（Widget）**：侧栏轻量版，在右侧书桌旁显示简洁的变更流

## 配置

在插件设置中可以调整：

| 配置项 | 说明 | 默认值 |
|--------|------|--------|
| `maxEvents` | 内存中保留的最大事件数 | 200 |
| `debounceMs` | 事件防抖合并延迟（毫秒） | 200 |
| `watchPaths` | 额外监控的目录（绝对路径数组） | `[]` |
| `ignoredPatterns` | 忽略的文件/目录名模式 | `.git`, `node_modules` 等 |

## 工作原理

1. 插件加载时，自动递归监听 Hanako 的工作目录和配置的额外路径
2. `fs.watch` 捕获文件的 `change`（修改）、`add`（新增）、`unlink`（删除）、`rename`（重命名）事件
3. 事件经过防抖合并后存入内存环形缓冲区
4. 同时通过 EventBus 广播 `file-monitor:change` 事件
5. 前端的页面/Widget 通过 SSE 实时接收事件推送并渲染

## Agent 可用的 Bus 能力

插件注册了以下 EventBus handler，Agent 可以通过 `bus.request()` 调用：

- **`file-monitor:history`**：查询最近的变更历史。参数：`{ limit?: number, since?: number, type?: string }`
- **`file-monitor:stats`**：获取变更统计。返回 `{ total, recent5min, byType }`

## 卸载

在设置 → 插件页面点击删除即可。插件数据（`plugin-data/file-monitor/`）会保留，重新安装后配置还在。
