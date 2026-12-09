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

## 页边评论复验

规格见 [#14](https://github.com/yangbobo2021/paper-notes/pull/14)，产品版本为 [b9470d7](https://github.com/yangbobo2021/paper-notes/commit/b9470d74a78e5895af69bda2a65fea335756e491)，验收脚本版本为 [574c7fb](https://github.com/yangbobo2021/paper-notes/commit/574c7fb2e5b3fb7881560d07d2c8e9119499edf4)。

- 桌面实测首组卡片贴齐句首，冲突卡片往下排列，两个卡片组和正文随同一段文档滚动移动相同距离。页边容器透明，第二页的备注归属于第二页。
- 390×600 视口实测评论位于所属论文页下面。即使该页已有 13 张卡片，点选深处的无备注句子也能定位到完整输入框并保存。
- 首轮独立复审在混合分页导入中发现，有效的页外句子会导致已分页评论错位。修复前，新增断言复现了问题。修复后的夹具验证两页各自保留评论，未分页段落也能独立打开输入框。 [修复](https://github.com/yangbobo2021/paper-notes/pull/19) · [回归用例](https://github.com/yangbobo2021/paper-notes/pull/20)
- 完整脚本同时复验双语标记、悬停、取消选中、保存失败后重试、删除、AI 问答和 SQLite 重启后的持久化。脚本会生成滚动前后和窄屏输入的截图。[浏览器结果](result.json)

实现者和独立评估员在真实 Chrome 分别复跑修复后的脚本，均以 0 退出。HTTP 和 SQLite 的 4 项集成测试通过。[自动测试 CI](https://github.com/yangbobo2021/paper-notes/actions/runs/48249179846)

## 备注展开和问题编辑复验

卡片显示和问题编辑规则见 [规格 #22](https://github.com/yangbobo2021/paper-notes/pull/22)，实现见 [#24](https://github.com/yangbobo2021/paper-notes/pull/24)，集成测试见 [#25](https://github.com/yangbobo2021/paper-notes/pull/25)。

- Chrome 验证长备注折叠时截断，展开后完整正文或提问只出现一次。问答卡片保留状态、时间和已保存的回答。证据截图为 `collapsed-preview.png`、`expanded-question.png` 和 `reviewed-conversation.png`。
- 真实队列验证首问可以编辑、追问连续改两次只保留最新措辞、已答问题和历史保持原样。其他备注更新时保留正在编辑的草稿，检测到当前问题已获回复时主动关闭编辑框。先审阅再提交已打开的追问也能成功。HTTP 和 SQLite 同时验证过时队列 ID、陈旧版本和跨文档修改的拒绝行为。
- 旧版运行新增检查时，浏览器复现展开后的预览重复，HTTP 也缺少问题编辑入口。修复后的检查全部通过。[浏览器结果](result.json)
- 首轮独立复审还发现，已打开的问题编辑器未检测到回复，以及先审阅会导致已打开的追问提交冲突。两条路径都已加入浏览器回归。 [补充规格 #26](https://github.com/yangbobo2021/paper-notes/pull/26) · [边界修复 #27](https://github.com/yangbobo2021/paper-notes/pull/27)

最终版本的 Chrome 交付脚本由实现者和独立评估员分别运行，均以 0 退出，HTTP 和 SQLite 的 4 项集成测试通过。

## 备注操作图标复验

删除图标与折叠按钮在卡片顶部独立操作，确认取消时保留原卡片和折叠状态。普通备注、未答首问和未答追问的编辑图标分别紧跟对应文字，已答问题不会显示编辑入口。Chrome 验证键盘打开编辑框、窄屏触屏点按、以及原有删除与保存流程。截图为 `note-edit-icons.png`、`expanded-question.png` 和 `reviewed-conversation.png`。 [浏览器结果](result.json)

## 正文页距复验

宽屏下，展开页尾长备注、切换到编辑框、拉高编辑框和折叠都保持两页正文的顶边及底边坐标一致。长卡片可以越过分页边界，后续卡片沿页边避让。末页卡片溢出时，继续滚动文档即可到达编辑控件。

新增浏览器断言在旧版复现了第二页被下推 893 像素，在修复版通过。脚本保留 `page-gap-collapsed.png` 和 `page-gap-expanded.png` 两张证据图，也复跑了窄屏的页后备注流程。 [浏览器结果](result.json)

## 左侧浮动目录复验

桌面视口验证左侧目录按钮垂直居中，中英切换在它下方。目录以半透明浮层覆盖页面，打开和收起时正文尺寸、位置一致。鼠标从按钮滑入目录时继续显示，移出或选择章节时收起。键盘可打开、访问条目和按 Esc 返回目录按钮。验证顶部栏移除和导入论文的旧页码、批注提示隐藏。 [浏览器结果](result.json)

带有旧工具栏滚动留白的导入夹具也已复验。章节跳转和深链接都使用新的阅读顶部间距。 [跳转间距修复](https://github.com/yangbobo2021/paper-notes/pull/37)

## V1 论文包迁移复验

用一致的桌面 Chrome 视口比较旧版应用和新版应用生成的双语页面。现有论文包通过共享校验器，原 PDF 与包内 PDF 字节一致。两种语言的各 15 页逐张截图相同，句首、图片和表格的几何数据相同。备注正文、状态、位置和尺寸一致，展开卡片的截图允许最多 16 个像素有不超过 3/255 的通道差，覆盖 Chrome 文字抗锯齿的轻微抖动。

实际浏览器检查已注释句子悬浮及卡片反向高亮、选中、展开、Esc 清除，以及未注释句子的新建和草稿暂存。数据库检查对照附加前后每条原备注，另将导出结果导入空数据库对照语义。自动集成测试使用原创 PDF 夹具检查待回答、审阅历史、重复导入、冲突和包损坏。

`delivery/package-rendering.mjs` 读取 `PACKAGE_TEST_DIR` 中的三个隔离数据库。准备 `before.sqlite`、附加论文包后的 `candidate.sqlite`、将导出包导入空数据库所得的 `roundtrip.sqlite`，并在 `legacy-app/` 放置旧版本应用。用同页键 `shardstore` 启动两种应用后执行脚本。实际论文、批注、数据库副本和截图由本机保存。
