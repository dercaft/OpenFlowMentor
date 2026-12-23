# FlowMentor V4

FlowMentor V4 开源源码包，采用 **PolyForm Noncommercial License 1.0.0**（非商用许可，详见 [LICENSE](LICENSE)）。允许个人学习、研究与非商业用途的使用、修改与再分发，**禁止未经授权的商业使用**。压缩包不包含生产密钥、用户数据库、生产服务器配置或 Git 历史。

## 功能范围

- React 与 TypeScript 单页工作台，提供经典示例图谱、自建无限画布、画布聊天、学习笔记和导入会话。
- Python 标准库服务端与 SQLite 存储。登录后可保存画布、对话和学习笔记。
- JSON、Markdown、纯文本会话解析及来源回查。
- DeepSeek 服务端调用。调用者需自行申请密钥并通过环境变量提供。密钥不会编译到前端。
- Bilibili 和 YouTube 学习资源检索。该功能需要网络访问，并受第三方服务可用性和使用条款影响。
- 自建画布工作流关系图、上下分支曲线及节点关联高亮。
- TypeScript、模型、后端与浏览器交互检查。

示例对话和默认 Demo 使用虚构材料。没有附带真实用户账号、笔记或数据库。`index.html` 是一个预构建离线示例，直接打开可体验不依赖后端的图谱交互。要使用账号、持久化、导入分析和在线模型功能，请从本目录启动服务。

## 环境要求

- Python 3.9 或以上
- Node.js 18 或以上及 npm
- SQLite 由 Python 标准库提供
- 浏览器交互测试另需 Playwright Chromium

## 安装与运行

在本目录安装前端开发依赖并构建离线页面。

```sh
npm ci
npm run check
npm run build
```

启动本地服务。

```sh
python server.py
```

打开 `http://127.0.0.1:8000/`。数据库默认保存在本地 `data/notes.sqlite3`，请勿提交数据库文件。

需要 DeepSeek 时，在启动服务前设置 `DEEPSEEK_API_KEY`。PowerShell 示例为：

```powershell
$env:DEEPSEEK_API_KEY = "填入你自行申请的密钥"
python server.py
```

也可以设置 `APP_REGISTRATION_TOKEN` 限制新账号注册。若不设置，该本地示例不要求邀请码。所有密钥只能放在服务端环境变量或外部秘密管理服务中。不要把密钥写进源码、前端构建产物或公开配置文件。

不设置 DeepSeek 密钥时，离线示例和不依赖模型的页面仍可体验。账号、模型生成和需要网络的学习资源检索不可用。

## 检查

```sh
npm run test:model
python verify-server.py
```

浏览器检查需要下载 Playwright Chromium，并在另一个终端运行预览服务。

```sh
npx playwright install chromium
npm run preview
```

然后在新终端运行：

```sh
npm run test:ui
```

测试使用虚构账号和临时 SQLite 数据库，不会影响本地或生产数据。

## 部署模板

`deploy/` 包含通用的 systemd、Nginx 和环境变量示例，不含现有服务器、域名、账号或证书路径。需要自行配置域名、TLS 证书、注册邀请码和模型密钥。正式部署前请阅读 `deploy/README.md` 并审查安全配置。

## 文件说明

- `App.tsx`、`Graph.tsx`、`Canvases.tsx`、`LearningModules.tsx` 和 `canvas-library.ts` 为工作台与自建画布。
- `server.py` 提供账号、数据存储、模型模块与 API。
- `model.ts` 提供经典 Demo 数据和交互模型。
- `canvas-graph.ts` 提供自建工作流关系图的排版、曲线和高亮模型。
- `build.py` 将 TypeScript、CSS 和 React 运行时构建到 `index.html`。
- `package-lock.json` 锁定 npm 依赖。
- `verify-model.cjs`、`verify-server.py` 和 `verify-ui.cjs` 提供回归测试。
- `LICENSE`：非商用开源许可（PolyForm Noncommercial 1.0.0）。
- `docs/`：设计说明（`DESIGN.md`）、模块契约（`MODULE-CONTRACTS.md`）、会话解析规范（`SESSION-PARSE.md`）与第三方许可声明（`THIRD_PARTY_NOTICES.md`）。

## 已知限制

- 没有深层 Git 历史，因此本包无法证明其他分支或仓库历史中没有敏感内容。
- 本项目采用非商用许可（PolyForm Noncommercial 1.0.0），如需商业授权请另行联系项目负责人。
- DeepSeek 和网络资源功能需要各自的网络访问和服务可用性。
- 测试用例会创建临时 SQLite 数据库与虚构账号。
