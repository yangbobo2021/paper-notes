# 交付测试

验收记录 AT-paper-notes。产品版本为 [217273e](https://github.com/yangbobo2021/paper-notes/commit/217273ead8bd9397d379aa18cb92a14857910ea9)。

## 复跑

```sh
npm test
npm install --no-save --package-lock=false playwright
npx playwright install chromium
node delivery/browser.mjs
```

浏览器脚本使用原创示例，在临时 SQLite 中启动真实 HTTP 服务，并在结束时清理临时数据库。如果已经安装 Chromium 或 Playwright，可分别设置 `BROWSER_EXECUTABLE` 和 `PLAYWRIGHT_MODULE`。输出默认放在 `test-results/`，也可用 `ACCEPTANCE_EVIDENCE_DIR` 指定。记录包含 JSON 以及备注、问答、窄屏界面的截图。

## 结果

| 范围 | 实测 |
| --- | --- |
| R1 阅读和关联 | 中英句子共用标记；同句两条和邻句一条备注互相隔离；双向悬停不改变折叠或滚动；有、无备注的点击分别进入对应操作。 |
| R2 备注 | 新建只有输入、取消、确定；服务器确认前没有新卡；拒绝后保留草稿并成功重试；删除一条与删除最后一条的标记行为各自验证。 |
| R3 问答 | 从真实队列提交固定答案，保存审阅并追问，重启后保留原问题、回答和审阅时间。自动集成测试覆盖重复回复、陈旧版本和跨文档隔离。 |
| R4 运行与窄屏 | 用同一 SQLite 文件重启；390×600 窄屏下，在 13 张既有卡片之后直接显示并提交新建组件。 |

独立评估最初复现窄屏深链接后表单位于视口之外，以及多卡片时表单被栏内滚动裁切，修复分别在 [#6](https://github.com/yangbobo2021/paper-notes/pull/6) 和 [#7](https://github.com/yangbobo2021/paper-notes/pull/7) 合并。最终浏览器脚本由实现者和独立评估员分别运行，均以 0 退出。[浏览器结果](result.json) · [自动测试 CI](https://github.com/yangbobo2021/paper-notes/actions/runs/48242167944)

队列演练通过本地 CLI 提交固定回答。模型供应商及自动运行时机由后续集成确定。公开证据使用原创示例。

## 取消选中复验

新增规格 R1.6 的验证版本为 [b29795e](https://github.com/yangbobo2021/paper-notes/commit/b29795e314aad075cf51bbf4c92df452978b66b4)。查看[逐条规格覆盖表](coverage.md)。

实现者和独立评估员均在真实 Chrome 复跑完整脚本。先观察到缺少 Esc 入口，以及删除唯一备注后侧栏入口消失；修复后均通过。脚本检验三个取消路径、恢复带句子锚点的刷新、保留备注与卡片展开、保持待回答队列，以及保留或明确丢弃未提交草稿。
