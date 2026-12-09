# Paper Notes

一个本机运行的双语论文阅读与批注应用。点击句子就能新建备注或定位关联卡片。宽屏上，卡片贴在对应句子旁并随论文滚动。窄屏上，卡片显示在对应论文页下方。备注、问答历史和审阅结果保存在 SQLite。

## 启动

需要 Node.js 24 或更新版本。应用无运行时 npm 依赖。

```sh
npm run demo
npm start
```

浏览器打开 http://127.0.0.1:4178/。发布仓库中的示例内容为原创。可用 `PORT` 指定端口，`PAPER_NOTES_DB` 指定数据库文件，默认 `.data/paper-notes.sqlite`。

### 导入论文

对来自可信本地来源的转换产物，传入包含两个原生论文视图的 HTML 和对应句子索引。后端按文档键隔离同名句子与备注，重复导入同一文档键会更新视图并保留可匹配的备注。

```sh
node src/cli.mjs import my-paper /path/to/paper.html /path/to/sentences.json
```

访问 `/p/my-paper`。仓库之外的浏览器本地备注仍由原阅读页保存。本应用的新增记录直接写入数据库。

### 可移植论文包

[`.papernotes` V1 规范](FORMAT.md)定义原始 PDF、双语索引、版面和批注。Codex 或其他生成器可填写一个目录，再用共享打包器生成并校验包。论文包命令需要 Python 3，默认读取本机数据库。

```sh
python3 tools/paperpack.py build ./paper-stage ./paper.papernotes
python3 tools/paperpack.py validate ./paper.papernotes
node src/cli.mjs package-import my-paper ./paper.papernotes
node src/cli.mjs package-export my-paper ./paper-with-notes.papernotes
```

导入同一份包可安全复跑。与现有文档冲突时，命令保留目标数据并返回错误。初次附加旧文档时，`--attach-existing` 要求包内的双语索引和批注快照与当前记录一致，再替换该文档的渲染缓存。导出会读取应用里的当前批注与问答历史。

### AI 回答

在备注或追问中写 `@AI` 后，问题进入本地待回答队列。可以在任意后续时机由获授权的 AI 工作进程读取问题和上下文并提交回答。应用运行不需要模型密钥。

```sh
node src/cli.mjs pending
node src/cli.mjs answer 1 < answer.txt
```

首问和追问在待回答期间可以反复编辑。保存新措辞会替换待回答条目，工作进程使用最新一次 `pending` 返回的 ID 提交回答。答案持久化后，对应该回答的提问锁定并进入待审阅。可保存审阅，也可用 `@AI` 追加追问。已有问答与审阅时间保留在卡片中。

## 开发

- [产品意图](intent.md)
- [行为规格](spec.md)
- [实施与验收计划](plan.md)

`npm test` 运行实际 HTTP 与 SQLite 测试。服务默认仅绑定本机，用于单人阅读。
