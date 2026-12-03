![HNCode](imgs/HNCode.png)

# HNCode

---

[English](https://github.com/NiceHello666/HNCode/blob/main/README.md) | 简体中文 | [Wiki](https://github.com/NiceHello666/HNCode/blob/main/README_WIKI_CN.md)

一个住在终端里的编程 agent。指到某个仓库、说清楚要改什么，它会读文件、改文件、跑测试，全过程都在一个原始终端渲染器里完成，包括 Windows Terminal 上那些会让多数终端界面花屏的场景。

## 为什么用它

**原始终端，做对了。** agent 和终端之间没有 UI 库。渲染器自己写终端序列、自己维护单元格缓冲，所以 blessed 一类库会在非 TTY 流上花屏的 Windows Terminal，也能拿到和别处一致的排版。能力是实时探测的：同步输出、Kitty 键盘协议、图片协议，以及跟着背景色走的主题。

**打字时跟得上。** Markdown 按块渲染并带缓存，流式回复不用每一帧都重新解析整份记录；重绘只写变化的单元格。消息的 token 数按对象记忆化，并维护滚动总量，context 计量不再在每一轮里反复遍历长历史。读过几百个文件之后，这个差别肉眼可见。

**为「看代码」而做。** diff 和文件读取带语法高亮，行级红绿底色在鼠标选区下仍然保留，块注释整段灰色，CJK 宽字符对齐，滚动条有亚单元格精度，LaTeX 排版成位图并带 Unicode 与源码回退，Mermaid 画成图。`/raw` 可以逐字看模型的原始回复，用来分辨是回答本身不对还是渲染不对。

**全部就在这个仓库里。** 零运行时依赖：token 估算器、`/web` 背后的 RFC6455 WebSocket、图片编码器、语法高亮器、插件与 skill 管理器都在这里，能读也能改。`npm install -g @hncode/hncode` 装的就是这份代码。

---

## 一次会话

```bash
$ npm install -g @hncode/hncode
$ cd my-project
$ hncode

> 改完配置之后测试挂了，查清楚原因并修好
```

它会读配置和失败的测试，跑一遍测试，改文件，再跑一遍。每次工具调用都带着自己的语法高亮 diff，改动发生之前就已经在屏幕上。

---

## 核心特性

- **原生 TUI 渲染**: 使用原始终端序列渲染，完美兼容 Windows Terminal，解决 blessed 等库在 Windows 上的兼容性问题
- **双协议支持**: 同时支持 OpenAI-compatible API 和 Anthropic API
- **智能上下文管理**: 85% 使用率时自动压缩，AI 摘要保留历史对话
- **MCP 风格工具集**: Read, Write, Edit, Bash, Glob, Grep, TodoList, WebSearch, FetchURL 等
- **插件系统**: 可扩展的工具、命令和生命周期钩子
- **会话持久化**: 跨会话恢复对话
- **权限模式**: Ask, YOLO, Auto 三种工作流模式

---

## 安装

### 全局安装（推荐）

```bash
npm install -g @hncode/hncode
```

然后运行：
```bash
hncode
```

### 使用 npx（无需安装）

```bash
npx @hncode/hncode
```

---

## 桌面窗口

同一个命令行也带一个 Electron 窗口，用来做终端做不到的事：会话侧栏、对话里的图片、把整段对话存成 PNG、以及直接对输入框说话。

```bash
cd hncode-gui
npm install
npm start
```

它不是第二套实现。每一次对话仍然是同一个 `hncode -p … --output-format stream-json` 子进程，窗口只是渲染它的事件流；窗口写的设置就是终端读的那份 `config.toml`。

| 按键 | 作用 |
|---|---|
| `Ctrl+M` | 语音输入，长按说话、单击切换 |
| `Ctrl+K` | 聚焦输入框 |
| `Ctrl+N` | 新建会话 |
| `Ctrl+F` | 在对话里查找 |
| `Ctrl+G` | 给正在等输入的命令打字 |
| `Ctrl+B` | 把该命令转到后台 |
| `Ctrl+R` | 重新加载窗口和配置 |
| `?` | 完整列表 |

Tab 能到每个控件，侧栏用方向键走、回车打开，模型菜单也一样。

---

## 文档

本文件只是简要介绍。**完整文档**（所有命令、配置项、架构说明、插件与开发指南）请见 Wiki：

- **[Wiki（英文）](https://github.com/NiceHello666/HNCode/blob/main/README_WIKI.md)**
- **[Wiki（简体中文）](https://github.com/NiceHello666/HNCode/blob/main/README_WIKI_CN.md)**

---

## 贡献

**欢迎：**
- 提交问题报告 bug 或提出建议
- Fork 并创建拉取请求
- 分享您使用 HNCode 的体验

---

## 许可证

本项目的许可受 [PolyForm Noncommercial License 1.0.0](https://github.com/NiceHello666/HNCode/blob/main/LICENSE) 保护。

**简单来说:**
1. ✅ 非商业用途免费——个人项目、学习、研究、业余爱好，以及非商业组织
2. ✅ 可以修改和分享，但任何副本都必须附带许可证全文和「不得商用」的声明
3. ❌ 禁止任何形式的商业使用（出售、作为付费产品的一部分、或用于运营商业服务）
4. ℹ️ 这**不是** copyleft 许可：你自己新增的部分无需开源。商业使用需向作者单独获取授权。

### 关于商业合作

**这个项目不接受商业合作，也不以此为目的。**

做 HNCode 的初衷是给自己和愿意一起折腾的人一个用得顺手的工具，不是做一个产品，更不是一门生意。一旦引入商业合作，方向就会从「怎么让这个东西更好用」变成「怎么让它更赚钱」——需求优先级、功能取舍、甚至代码结构都会跟着变。那就不是同一个项目了。

所以：

- 不接受投资、赞助换功能、白标授权、或者「帮你做个商业版」
- 不会因为某个客户的需求改变既定的设计取舍
- 个人和企业**内部**把它当工具用（包括在商业公司里写代码）是正常运行方式，不受限制——禁止的是拿它去做生意，不是用它干活

这个项目会一直按非商业的方式走下去。觉得有用，用就是了；想让它更好，提 issue 或者 PR。

---

**NPM 包**: [@hncode/hncode](https://www.npmjs.com/package/@hncode/hncode)  
**GitHub**: [NiceHello666/HNCode](https://github.com/NiceHello666/HNCode)
