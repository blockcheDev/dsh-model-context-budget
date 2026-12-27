# 模型上下文预算

打开会话，从左侧进入「模型上下文预算」。页面按已注册的供应商列出模型，当前供应商排在最前，当前模型有文字标记。点击「刷新配置」可重新读取。页面和 `model_context_budget` 工具都只支持读取，不修改配置或触发压缩。

## 如何看表

- **生效窗口** `W` 来自 `llm.resolveModelInfo` 的 `context.contextWindow`。供应商目录由 `listProviders` 和 `listModels` 提供。
- **默认输出预留** `O` 取自适配器的 `defaultMaxTokens`，未指定时按 0 计算。DSH 0.4.0-rc.1 的触发阈值不扣除 `O`。单次请求覆盖 `maxTokens` 时，按比例计算的原文保留预算可能变化。
- **压缩阈值** 为 `floor(min(W × thresholdRatio, W − headroomTokens))`。官方默认 `thresholdRatio: 0.9`、`headroomTokens: 32768`。
- **近期对话预算** 按行标注生效的保留形式：
  - **检查点引用**（DSH 0.4.0-rc.1 默认）：`min(quoteTokens, floor(W × quoteRatio))`，是检查点中近期对话的引用上限，不代表实际引用量。比例基于整个窗口 `W`，不扣除输出预留或压缩余量。`quoteTokens: 0` 表示不引用对话。
  - **原文保留**（设置 `retainTail: true`）：固定 `retainTokens` 或 `floor((W − O) × retainRatio)`，表示自动压缩时可作为原始消息保留的 token 预算。该预算必须低于压缩阈值。
- **自动压缩** 显示当前会话预设的开关。关闭时，阈值仍表示策略计算结果。模型专属压缩策略会在模型名下标注。

所有模型都使用当前会话实际挂载的 `BasicCompactionEngine` 策略，按供应商和模型匹配覆盖项。无法识别策略时仍可查看模型窗口。页面展示读取时的配置，不跟踪单次请求的用量。RC1 会检查触发阈值是否为摘要留够 `minSummaryTokens` 输出，本页不计算摘要预算。工具输出中的 `policy.retainTail` 区分原文保留与检查点引用，`budget` 仅包含生效形式对应的 `retainTokens` 或 `quoteTokens`。

## 构建与安装

```sh
npm test
npm run build
```

使用 Node.js 24.9 或以上版本，无需下载依赖。插件 1.3.0 对应 DSH `^0.4.0-rc.1` 的 `resolveCompactSpec`。DSH 0.3.x 与 0.4.0-alpha.1 使用旧公式，请保留插件 1.2.0。集成测试使用 `DSH_INSTALL_DIR` 指向的 DSH 安装，验证清单兼容性、认证通道及官方引擎的默认预算。构建会校验插件清单、语言资源和 JavaScript 语法。生成的 `dist/` 不入库。

构建后通过 DSH 的 **Plugins → Add plugin** 选择本地仓库目录安装。发布前用 `npm pack --dry-run` 检查运行文件是否齐全。

长期维护的稳定包名为 `@local/model-context-budget`，Loader entry ID 为 `@local/model-context-budget:budget`，Client 页面 key 为 `@local/model-context-budget:page`。GitHub 仓库名与 npm 包名可以不同。后续迭代保持这些身份不变，修改源码、递增 manifest 版本并重新构建；构建脚本不锁定发布版本。

### 从自动生成包迁移

1.0.1 将旧包 `@dsh-local/view-559fb07a-7828-4e51-a989-88b2f9591ca1` 迁移为上述可读包名，并同步加载声明、Client Module Loader ID、页面/翻译命名空间及 RPC 路径。已有安装应先通过官方插件管理移除旧包，再构建并安装本维护目录，避免新旧插件并存。正式模型配置保存在官方配置服务，不依赖插件包名，无需搬迁；内存草稿及未确认预览随旧插件卸载失效。

原个性化页面创建卡片仍绑定旧包名和 DSH 保留的生成副本；它不会跟随本仓库更新，不再用于恢复或管理长期维护版。再次使用旧卡片恢复会重新安装旧身份的生成副本，可能与维护版冲突。今后统一通过 **Plugins** 管理本维护目录，按返回的 `application` / `nextStep` 判断是否已生效或需要重启；构建成功不等于当前 GUI 已更新。
