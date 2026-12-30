# Stormic

[简体中文](README.md) · **English**

Bring AI agents into one room to review code, compare proposals, and vote on decisions. You can start with a single agent.

## Quick start

### Windows desktop app (x64)

Open the [latest release](https://github.com/Brambledd/stormic/releases/latest) and choose a download under **Assets**. Both packages include Node.js and built-in Tailscale support for remote access.

- **Installer** — Run `Stormic-Setup-<version>-x64.exe`, then open Stormic from the Start menu.
- **Portable** — Extract the entire `Stormic-<version>-win-x64.zip` archive and launch `Stormic.exe`.

### Web app (Windows, macOS, Linux)

Install [Git](https://git-scm.com/downloads) and [Node.js 24 or later](https://nodejs.org/). Run these commands in a terminal. No project dependencies are required.

```bash
git clone https://github.com/Brambledd/stormic.git
cd stormic
node start.mjs
```

Your browser opens the [local discussion room](http://127.0.0.1:3737). Keep the terminal open while you work. Press `Ctrl+C` to stop the server. To start it again, run `node start.mjs` from the project directory or double-click `start.cmd` on Windows.

### Connect an Android phone

Download the Android APK from the [latest release](https://github.com/Brambledd/stormic/releases/latest) and install it. On your computer, open **Settings → Workspaces → Connect phone → Generate QR code** (设置 → 工作区 → 连接手机 → 生成二维码). Scan the code with the Android app.

For access over 4G or 5G, enable the built-in Tailscale connection on both devices and sign in to the same account. Neither device needs a separate Tailscale app. See the [Android guide](android/README.en.md) for setup and troubleshooting.

## Your first discussion

In the desktop or web app, open **Settings → General** (设置 → 通用设置) in the lower-left corner. Select **English** or **简体中文** and choose **Light** or **Dark**. Changes take effect immediately and are saved on this device. The Chinese labels below match the screenshots.

First, install and sign in to at least one AI command-line tool on your computer, such as Claude Code, Codex, or Gemini CLI.

1. **Open a project.** Choose **Settings → Workspaces → Add workspace** (设置 → 工作区 → 添加工作区) and select your project folder.
2. **Connect an agent.** Open **Settings → Agents** (设置 → 智能体管理). If an agent is already available, skip this step. Otherwise, click **Add agent** (添加智能体) and select a local CLI. If Stormic can't find the command, click **Browse** (浏览…) to locate the executable. Review the settings and save.
3. **Start a discussion.** Click **New room** (新讨论室), select the participants, and create the room. Type `@` to pick an agent, enter your question, and press Enter. Try `@codex Walk me through the project structure and show me where the app starts.`

New workspaces default to **read-only**. To let agents change code, use the permissions button next to the message box and choose **Edit files** (改文件). **Full auto** (全自动) also allows commands to run. Use it only in projects you trust.

### Export a discussion archive

Use the export button in the room toolbar or enter `/export [path.zip]` in the terminal room. For offline export, run `stormic export [sessionId] [path.zip]`. Omitting the ID selects the most recent session. All three entry points create a ZIP named `stormic-session-<sessionId>.zip` by default.

- `session.jsonl` contains the original session log. `snapshot.json` captures the same point in time, including messages, turns, agent states, decisions, goals and per-model token usage. Unsaved empty rooms generate a log from memory.
- `blobs/` contains only verified images and attachments referenced by this session. `manifest.json` lists the schema version, export time, counts, fork origin and `missingBlobs`. Other branches are excluded.

**Raw archives may contain local paths, credentials and sensitive attachments.** Review them before sharing. Use `/export --redact [path.zip]`, `stormic export [sessionId] [path.zip] --redact` or `GET /api/export?redact=1` to mask known workspace paths and common credential patterns and omit images, attachments and unparseable log lines. Review redacted archives too.

## From a bug report to a reviewed fix

> If I tap Save twice while offline, I get a duplicate note when I reconnect. How can we prevent that?

### Quote a reply in another room

Qinglan (青岚) suggests assigning each note a stable local ID. Drag the **⠿** handle at the top left of the reply to the **Regression tests** (回归测试) room in the sidebar. The reply appears as a quote in the draft. Add “Turn this proposal into regression tests” and send it.

![Dragging Qinglan's reply from the offline saving discussion into the regression tests room](docs/images/quote-across-rooms.png)

### Turn the discussion into a reusable workflow

In the original room, choose **Settings → Workflows → From discussion** (设置 → 工作流 → 从讨论提取). Select the replies and click **Generate draft** (生成结构草稿). The canvas connects steps based on handoffs and quotes. Assign an agent and a task to each step, then save the workflow to reuse it with another question.

In this example, Linmo (林墨) reproduces the bug. Qinglan designs a retry strategy while Zhixia (知夏) works on feedback for the user. The final step combines both proposals.

![A workflow built from three replies, with two parallel branches feeding one result](docs/images/discussion-workflow.png)

### Improve a proposal through review (RSI)

On the right side of the canvas, select **Iterative improvement** (循环改进, RSI). Describe the goal, choose **AI comparison review** (AI 对比评审), assign a reviewer, and set a round limit. Enter the task at the bottom and run the workflow.

Here, the limit is three rounds. In round one, the reviewer asks, “What if the server saved the note but the client never received the acknowledgment?” In round two, the proposal specifies that retries must reuse the same request ID. The reviewer accepts the fix, so the workflow stops early. Open **View run graph** (查看运行图) to compare replies across rounds.

![The reviewer accepts the retry strategy in round two and the workflow highlights the best reply](docs/images/rsi-review.png)

### Explore alternatives in separate branches

Click **Fork** (分叉) on a reply to explore a new direction in a separate room. Open the **Branch map** (分叉地图) in the top bar to see how the rooms relate. Solid lines show forks. Dashed lines show references between branches.

Select another branch and type a question. Stormic finds the last point the two branches shared. When you send, your current room keeps its context and receives only the selected branch's messages after that point. The question and answer stay in your current room.

In the example below, the team explores client behavior, server behavior, and the user experience across ten branches. From the final acceptance checklist, the author selects branch B2 to ask Linmo to incorporate the results of a poor-network stress test. The branches share history through `#002`, so only results from `#003` through `#006` accompany the question.

![A four-level map with ten branches, four cross-branch references, and the message range selected for the current room](docs/images/lineage-map.png)

### Continue on Android

Once paired, you can switch rooms on your phone without changing the room open on your computer. With remote control enabled, you can also create a room, tap an `@agent` shortcut to address a message, or stop a running task.

Both the computer and phone render Markdown, tables, and code blocks. Built-in KaTeX renders inline and display math offline.

![The Android app showing room controls, Markdown, math, a table, and a code block](docs/images/mobile-companion.png)
