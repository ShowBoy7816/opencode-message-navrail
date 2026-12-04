# OpenCode 消息导航条

[![npm](https://img.shields.io/npm/v/opencode-message-navrail.svg)](https://www.npmjs.com/package/opencode-message-navrail)
[![license](https://img.shields.io/npm/l/opencode-message-navrail.svg)](./LICENSE)

给 OpenCode Desktop 右侧加一条消息导航轨：每条用户消息一个序号，点击跳到对应位置，悬停显示那条输入的预览。纯 GUI 插件实现，不改 OpenCode 源码。

## 功能

- 右侧竖排序号，一条用户消息一个，按时间从上往下递增。
- 默认只显示当前轮上下各 10 轮，最多 21 个；更早或更晚的轮次通过两端的 `⋯` 进入。
- 点击序号跳到对应消息，把用户气泡的顶部对齐到标题栏下方，而不是停在气泡底部。
- 悬停序号显示约 3 行输入预览、轮次序号和时间，预览卡贴着对应的点。
- 点击上方 `⋯` 直达第一条用户消息，点击下方 `⋯` 滚到最新消息。
- 导航轨跟随聊天区而不是窗口：打开右侧审查面板、拖动分隔条或缩放窗口时，它会贴着聊天区滚动条左侧移动，并在聊天区变窄时自动缩小，避免挡住消息文字。
- 切换到其他会话再切回来时，停在离开时的位置；新打开 OpenCode 后第一次进入的会话仍然默认在最新消息处。
- 跳转到很早的消息需要分页加载历史，加载期间会话中央会显示「正在加载第 N 条消息…」和转圈提示，当前序号也会脉冲高亮。
- 滚动聊天记录时，序号窗口跟随当前轮移动；会话切换、历史加载、新增消息都会自动刷新。
- 配色使用应用的 `--v2-*` 主题变量，跟随明暗主题。

## 需要

- OpenCode Desktop 2.4.x（GUI 插件 API 目前标记为 experimental，升级后可能需要跟进）
- Node.js 20+（仅从源码构建时需要）

## 安装

### 从 npm 或 GitHub

```sh
opencode plugin add opencode-message-navrail@latest
# 或直接从 GitHub 安装
opencode plugin add github:ShowBoy7816/opencode-message-navrail
```

也可以手动写进全局配置 `~/.config/opencode/opencode.json` 的 `plugins`：

```json
{
  "plugins": ["opencode-message-navrail"]
}
```

> 也可以直接用 GitHub 仓库安装；需要改代码或本地调试时用下面的源码方式。

### 从源码

```bash
git clone https://github.com/ShowBoy7816/opencode-message-navrail.git
cd opencode-message-navrail
npm install
npm run build
```

构建产物是 `dist/gui-experimental.cjs`，桌面端通过 `./gui-experimental` 这个导出读取它。

在全局配置里加入插件目录的绝对路径：

```json
{
  "plugins": ["/absolute/path/to/opencode-navrail"]
}
```

重新加载 OpenCode Desktop（`视图 → 重新加载` 或 `⌘R`），打开任意有用户消息的会话，右侧就会出现导航序号。

## 选项

可以在 `opencode.json` 的插件条目里配置（对象形式）：

```json
{
  "plugins": [
    {
      "package": "opencode-message-navrail",
      "options": { "maxItems": 300 }
    }
  ]
}
```

`maxItems` 是预加载历史消息的上限，默认 500。

## 实现说明

- GUI 部分 (`src/gui.tsx`) 用 `Plugin.define` 注册，向 `document.body` 挂一个固定定位的容器，用 Solid 渲染导航轨。
- 消息历史通过 `client.message.list({ sessionID, type: "user" })` 分页拉取，合并当前 `data.session.message.list()` 里已加载的实时消息。
- 跳转复用应用自身的 `#message-<id>` 锚点机制：桌面端用的是内存路由，所以插件拼出「当前路由 + hash」的完整地址，再点一个临时 `<a>`，让应用的路由器和时间线游标接管加载、挂载与滚动。
- 目标不在当前消息窗口时，先 `session.message.sync`，再用 `more()` / `loadMore()` 一页页加载到目标存在，与内置「跳转到消息」对话框的做法一致。
- 时间线的吸顶标题栏是覆盖在滚动容器上方的 overlay。插件读取虚拟列表发布的 `--session-header-height`，用「标题高度 + 16px」作为阅读位置，并把 `[data-component="user-message"]` 气泡本身对齐到该位置。
- 位置记忆以会话 id 为键保存滚动容器的 `scrollTop`。切回某个会话时，插件向时间线派发一个向上的 `wheel`，让它退出「跟随最新消息」，再写回保存的偏移，并在虚拟列表测量、分页的几百毫秒内继续校正，避免被拉回最底部。已经贴近底部的会话不记录，下次进入自然停在最新消息。
- 跳转到尚未加载的消息时，导航轨和会话中央会显示加载提示；历史分页完成后提示自动消失。
- `src/index.ts` 是一个空的 server 插件定义，只用来提供稳定的插件 id。

## 开发

```bash
npm install
npm run typecheck
npm run build
```

发布前 `prepack` 会自动跑类型检查和构建：

```bash
npm publish
```

## 已知限制

- GUI 插件 API 还是 experimental，OpenCode 升级后可能需要跟着调整。
- 只统计用户消息，不统计 agent 回复。
- 会话位置记忆只在当前 OpenCode 窗口打开期间有效，重启后清空（符合「新打开就回到最新消息」的预期）。
- 消息非常多的会话里，序号会变得很密（默认只取最近 500 条）。
- 会话内右侧如果打开了较宽的面板，导航轨仍固定在窗口最右侧。
- 仅支持 OpenCode Desktop，不适用于 TUI。

## 许可证

[MIT](./LICENSE)
