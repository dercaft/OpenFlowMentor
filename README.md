# FlowMentor · 用以致学

把工作中的对话整理成图谱。沿着一个问题追问，回看原文，用实验验证理解。

![FlowMentor 工作台，展示 CSV 批量导入的步骤、失败原因和相关知识](docs/workspace.png)

## 试一试

下载仓库后，用浏览器打开 `index.html`。离线示例无需安装或登录。

1. 打开「我的聊天」→「从失败到可靠写入」。
2. 读一读第一个问题的回答。第二行校验失败后，为什么第一行还在数据库里？
3. 切到「学习产物」，分别选择「逐行提交」和「整批事务」。每次点击「运行实验」，比较写入条数。

## 使用自己的会话

在仓库根目录运行以下命令。需要 Python 3.9 或更高版本。

```sh
python3 server.py
```

打开 [本地工作台](http://127.0.0.1:8000/)，从侧栏选择「导入学习记录」。支持 JSON、Markdown 和纯文本。可先试用[示例会话](examples/sample-session.md)。

游客项目保存在当前浏览器。登录后，服务端将自建项目、画布对话和学习笔记保存在 SQLite，默认路径为 `data/notes.sqlite3`。

注册和保存数据无需模型密钥。可用 `APP_REGISTRATION_TOKEN` 设置注册邀请码。

如需在线回答或会话分析，请在启动服务前设置 `DEEPSEEK_API_KEY`，然后登录工作台。服务端会将问题和相关上下文发送给 DeepSeek。分析会话时会发送会话原文。

## 开发

修改前端后，使用 Node.js 18 或更高版本和 npm 重新构建。

```sh
npm ci
npm run build
npm test
python3 verify-server.py
```

运行浏览器测试前，执行 `npx playwright install chromium` 和 `npm run preview`。保持预览服务运行，在另一个终端执行 `npm run test:ui`。

[工作台操作](docs/DESIGN.md) · [会话解析](docs/SESSION-PARSE.md) · [模块接口](docs/MODULE-CONTRACTS.md) · [部署](deploy/README.md)

[MIT + NO CLAUDE License (MITNC-1.0)](LICENSE) · [第三方声明](docs/THIRD_PARTY_NOTICES.md)
