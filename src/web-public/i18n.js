export const LANGUAGES = [
  {
    "id": "zh",
    "label": "中文"
  },
  {
    "id": "en",
    "label": "English"
  }
];

export const DEFAULT_LANG = "en";

export const MESSAGES = {
  "app.title": {
    "zh": "hncode",
    "en": "hncode"
  },
  "login.heading": {
    "zh": "hncode",
    "en": "hncode"
  },
  "login.lede": {
    "zh": "访问令牌保存在 config.toml 里，第一次运行时自动生成，之后一直不变。",
    "en": "The access token lives in config.toml. It is generated once and stays the same."
  },
  "login.tokenLabel": {
    "zh": "访问令牌",
    "en": "Access token"
  },
  "login.submit": {
    "zh": "进入",
    "en": "Sign in"
  },
  "login.badToken": {
    "zh": "令牌不对。",
    "en": "Invalid token."
  },
  "login.failed": {
    "zh": "登录失败。",
    "en": "Sign-in failed."
  },
  "login.unreachable": {
    "zh": "连不上服务：",
    "en": "Cannot reach the server: "
  },
  "login.foot": {
    "zh": "本地服务，只监听回环地址。在任意一个终端里运行 /web 都能看到这台机器上的所有会话。",
    "en": "Local service, loopback only. Run /web in any terminal to see every session on this machine."
  },
  "home.brandSuffix": {
    "zh": "会话",
    "en": "sessions"
  },
  "home.lede": {
    "zh": "这台机器上的所有会话。运行中的可以继续对话，已退出的只能查看。",
    "en": "Every session on this machine. Running ones accept input; exited ones are read-only."
  },
  "home.empty": {
    "zh": "还没有任何会话。在终端里运行 hncode 开始一个。",
    "en": "No sessions yet. Start one by running hncode in a terminal."
  },
  "home.live": {
    "zh": "运行中",
    "en": "Running"
  },
  "home.saved": {
    "zh": "已退出",
    "en": "Exited"
  },
  "home.readonly": {
    "zh": "只读",
    "en": "Read-only"
  },
  "home.untitled": {
    "zh": "未命名",
    "en": "Untitled"
  },
  "home.noWorkspace": {
    "zh": "未知目录",
    "en": "Unknown directory"
  },
  "home.refresh": {
    "zh": "刷新",
    "en": "Refresh"
  },
  "home.logout": {
    "zh": "退出登录",
    "en": "Sign out"
  },
  "home.colTitle": {
    "zh": "会话",
    "en": "Session"
  },
  "home.colUpdated": {
    "zh": "最后活动",
    "en": "Last active"
  },
  "home.colRounds": {
    "zh": "回合",
    "en": "Turns"
  },
  "home.sessionCount": {
    "zh": "{n} 个会话",
    "en": "{n} session(s)"
  },
  "home.loadFailed": {
    "zh": "读取会话列表失败：",
    "en": "Could not load sessions: "
  },
  "home.justNow": {
    "zh": "刚刚",
    "en": "just now"
  },
  "home.minutesAgo": {
    "zh": "{n} 分钟前",
    "en": "{n}m ago"
  },
  "home.hoursAgo": {
    "zh": "{n} 小时前",
    "en": "{n}h ago"
  },
  "home.daysAgo": {
    "zh": "{n} 天前",
    "en": "{n}d ago"
  },
  "nav.chat": {
    "zh": "对话",
    "en": "Chat"
  },
  "nav.readonly": {
    "zh": "只读",
    "en": "read-only"
  },
  "nav.ariaLabel": {
    "zh": "视图切换",
    "en": "views"
  },
  "rail.ariaLabel": {
    "zh": "会话列表",
    "en": "sessions"
  },
  "nav.tasks": {
    "zh": "任务",
    "en": "Tasks"
  },
  "nav.files": {
    "zh": "文件",
    "en": "Files"
  },
  "nav.logs": {
    "zh": "日志",
    "en": "Logs"
  },
  "nav.tools": {
    "zh": "工具",
    "en": "Tools"
  },
  "nav.commands": {
    "zh": "命令",
    "en": "Commands"
  },
  "nav.connecting": {
    "zh": "连接中",
    "en": "Connecting"
  },
  "nav.connected": {
    "zh": "已连接",
    "en": "Connected"
  },
  "nav.disconnected": {
    "zh": "断开，重连中",
    "en": "Disconnected, retrying"
  },
  "nav.language": {
    "zh": "语言",
    "en": "Language"
  },
  "rail.heading": {
    "zh": "会话",
    "en": "Sessions"
  },
  "rail.empty": {
    "zh": "还没有其它会话",
    "en": "No other sessions"
  },
  "rail.noMatch": {
    "zh": "没有匹配的会话",
    "en": "No session matches"
  },
  "rail.noWorkspace": {
    "zh": "未知目录",
    "en": "Unknown directory"
  },
  "rail.current": {
    "zh": "当前",
    "en": "Current"
  },
  "rail.search": {
    "zh": "搜索 id / 标题 / 目录",
    "en": "search id / title / workspace"
  },
  "rail.all": {
    "zh": "所有会话",
    "en": "All sessions"
  },
  "rail.open": {
    "zh": "会话列表",
    "en": "Sessions"
  },
  "chat.untitled": {
    "zh": "会话",
    "en": "Session"
  },
  "chat.interrupt": {
    "zh": "中断",
    "en": "Interrupt"
  },
  "chat.placeholder": {
    "zh": "输入消息，Enter 发送，Shift+Enter 换行",
    "en": "Message the agent. Enter sends, Shift+Enter adds a line"
  },
  "chat.send": {
    "zh": "发送",
    "en": "Send"
  },
  "chat.shellHint": {
    "zh": "行首加 ! 直接执行命令",
    "en": "A leading ! runs the line in the shell"
  },
  "chat.running": {
    "zh": "运行中",
    "en": "Running"
  },
  "chat.idle": {
    "zh": "空闲",
    "en": "Idle"
  },
  "chat.toggleHint": {
    "zh": "点击展开原文",
    "en": "Click to expand"
  },
  "role.user": {
    "zh": "你",
    "en": "You"
  },
  "role.assistant": {
    "zh": "AI",
    "en": "AI"
  },
  "role.tool": {
    "zh": "工具",
    "en": "Tool"
  },
  "role.toolResult": {
    "zh": "输出",
    "en": "Output"
  },
  "role.system": {
    "zh": "系统",
    "en": "System"
  },
  "role.warn": {
    "zh": "警告",
    "en": "Warn"
  },
  "role.thinking": {
    "zh": "思考",
    "en": "Thinking"
  },
  "role.shell": {
    "zh": "shell",
    "en": "shell"
  },
  "role.plan": {
    "zh": "计划",
    "en": "Plan"
  },
  "role.compaction": {
    "zh": "压缩",
    "en": "Compact"
  },
  "role.aborted": {
    "zh": "中止",
    "en": "Aborted"
  },
  "role.bgTask": {
    "zh": "任务",
    "en": "Task"
  },
  "role.error": {
    "zh": "错误",
    "en": "Error"
  },
  "role.queued": {
    "zh": "队列",
    "en": "Queued"
  },
  "role.steer": {
    "zh": "注入",
    "en": "Steer"
  },
  "tool.running": {
    "zh": "运行中",
    "en": "running"
  },
  "tool.done": {
    "zh": "完成",
    "en": "done"
  },
  "tool.failed": {
    "zh": "失败",
    "en": "failed"
  },
  "compact.running": {
    "zh": "正在压缩",
    "en": "Compacting"
  },
  "compact.done": {
    "zh": "压缩完成",
    "en": "Compaction complete"
  },
  "compact.cancelled": {
    "zh": "压缩取消",
    "en": "Compaction cancelled"
  },
  "compact.amount": {
    "zh": "{before} → {after} tokens",
    "en": "{before} → {after} tokens"
  },
  "tasks.heading": {
    "zh": "后台任务",
    "en": "Background tasks"
  },
  "tasks.refresh": {
    "zh": "刷新",
    "en": "Refresh"
  },
  "tasks.empty": {
    "zh": "没有后台任务。",
    "en": "No background tasks."
  },
  "tasks.colId": {
    "zh": "ID",
    "en": "ID"
  },
  "tasks.colKind": {
    "zh": "类型",
    "en": "Kind"
  },
  "tasks.colStatus": {
    "zh": "状态",
    "en": "Status"
  },
  "tasks.colSummary": {
    "zh": "摘要",
    "en": "Summary"
  },
  "tasks.stop": {
    "zh": "停止",
    "en": "Stop"
  },
  "files.heading": {
    "zh": "会话改动",
    "en": "Session changes"
  },
  "files.sub": {
    "zh": "本轮对话读写过的文件",
    "en": "Files this conversation read or wrote"
  },
  "files.empty": {
    "zh": "本会话还没有读写文件。",
    "en": "No files read or written yet."
  },
  "files.colPath": {
    "zh": "路径",
    "en": "Path"
  },
  "files.colOps": {
    "zh": "操作",
    "en": "Ops"
  },
  "files.colCount": {
    "zh": "次数",
    "en": "Count"
  },
  "logs.heading": {
    "zh": "事件日志",
    "en": "Event log"
  },
  "logs.clear": {
    "zh": "清空",
    "en": "Clear"
  },
  "logs.sub": {
    "zh": "最近的会话事件，最新的在最下面",
    "en": "Recent session events, newest last"
  },
  "tools.heading": {
    "zh": "可用工具",
    "en": "Tools available"
  },
  "tools.sub": {
    "zh": "由本会话的模型调用",
    "en": "Callable by the model in this session"
  },
  "commands.heading": {
    "zh": "斜杠命令",
    "en": "Slash commands"
  },
  "commands.sub": {
    "zh": "与终端完全一致",
    "en": "Identical to the terminal"
  },
  "side.runtime": {
    "zh": "运行",
    "en": "Runtime"
  },
  "settings.open": {
    "zh": "设置",
    "en": "Settings"
  },
  "settings.title": {
    "zh": "设置",
    "en": "Settings"
  },
  "settings.close": {
    "zh": "关闭",
    "en": "Close"
  },
  "settings.save": {
    "zh": "保存",
    "en": "Save"
  },
  "settings.session": {
    "zh": "会话",
    "en": "Session"
  },
  "settings.titleLabel": {
    "zh": "标题",
    "en": "Title"
  },
  "settings.titleSaved": {
    "zh": "标题已保存",
    "en": "Title saved"
  },
  "settings.providers": {
    "zh": "Provider",
    "en": "Providers"
  },
  "settings.noProviders": {
    "zh": "还没有配置 provider",
    "en": "No providers configured"
  },
  "settings.discover": {
    "zh": "拉取模型",
    "en": "discover"
  },
  "settings.foundModels": {
    "zh": "找到 {n} 个模型",
    "en": "Found {n} model(s)"
  },
  "settings.import": {
    "zh": "导入",
    "en": "import"
  },
  "settings.imported": {
    "zh": "已导入 {name}，新增 {n} 个模型",
    "en": "Imported {name}, {n} new model(s)"
  },
  "settings.importKnown": {
    "zh": "从 models.dev 导入",
    "en": "Import from models.dev"
  },
  "settings.keyPrompt": {
    "zh": "请输入 {name} 的 API key：",
    "en": "API key for {name}:"
  },
  "settings.addProvider": {
    "zh": "添加",
    "en": "Add"
  },
  "settings.added": {
    "zh": "已添加 {name}",
    "en": "Added {name}"
  },
  "settings.remove": {
    "zh": "删除",
    "en": "remove"
  },
  "settings.removed": {
    "zh": "已删除 {name}",
    "en": "Removed {name}"
  },
  "settings.confirmRemove": {
    "zh": "删除 provider {name}？它的模型也会一并移除。",
    "en": "Delete provider {name}? Its models go too."
  },
  "settings.noMatch": {
    "zh": "没有匹配项",
    "en": "No match"
  },
  "settings.nameRequired": {
    "zh": "名称不能为空",
    "en": "Name is required"
  },
  "settings.failed": {
    "zh": "操作失败：",
    "en": "Failed: "
  },
  "settings.prefs": {
    "zh": "偏好",
    "en": "Preferences"
  },
  "settings.info": {
    "zh": "当前生效",
    "en": "In force"
  },
  "settings.model": {
    "zh": "模型",
    "en": "Model"
  },
  "settings.provider": {
    "zh": "Provider",
    "en": "Provider"
  },
  "settings.protocol": {
    "zh": "协议",
    "en": "Protocol"
  },
  "settings.endpoint": {
    "zh": "端点",
    "en": "Endpoint"
  },
  "settings.key": {
    "zh": "密钥",
    "en": "API key"
  },
  "settings.workspace": {
    "zh": "目录",
    "en": "Workspace"
  },
  "settings.ctx": {
    "zh": "上下文窗口",
    "en": "Context window"
  },
  "settings.phName": {
    "zh": "名称",
    "en": "name"
  },
  "settings.phUrl": {
    "zh": "接口地址",
    "en": "base URL"
  },
  "settings.phKey": {
    "zh": "API key",
    "en": "API key"
  },
  "settings.phFilter": {
    "zh": "筛选",
    "en": "filter"
  },
  "settings.tagKey": {
    "zh": "已设密钥",
    "en": "key"
  },
  "settings.tagNoKey": {
    "zh": "无密钥",
    "en": "no key"
  },
  "settings.noUrl": {
    "zh": "未设置地址",
    "en": "(no url)"
  },
  "settings.modelCount": {
    "zh": "{n} 个模型",
    "en": "{n} model(s)"
  },
  "settings.valSet": {
    "zh": "已设置",
    "en": "set"
  },
  "settings.valNotSet": {
    "zh": "未设置",
    "en": "not set"
  },
  "pref.affinity": {
    "zh": "亲和度",
    "en": "Affinity"
  },
  "affinity.blunt": {
    "zh": "直白",
    "en": "Blunt"
  },
  "affinity.calm": {
    "zh": "冷静",
    "en": "Calm"
  },
  "affinity.focused": {
    "zh": "专注",
    "en": "Focused"
  },
  "affinity.friendly": {
    "zh": "友好",
    "en": "Friendly"
  },
  "affinity.eager": {
    "zh": "积极",
    "en": "Eager"
  },
  "affinity.label": {
    "zh": "亲和度",
    "en": "Affinity"
  },
  "affinity.bluntHint": {
    "zh": "只说做了什么，别的都不加",
    "en": "the work and nothing around it"
  },
  "affinity.calmHint": {
    "zh": "一两句话交代结果，此外不主动",
    "en": "the outcome, hands-off beyond that"
  },
  "affinity.focusedHint": {
    "zh": "做完即止，不多说",
    "en": "the task done, nothing volunteered"
  },
  "affinity.friendlyHint": {
    "zh": "用心的同事会提的就提",
    "en": "a careful colleague would mention it"
  },
  "affinity.eagerHint": {
    "zh": "会提取舍、风险和下一步",
    "en": "risks, trade-offs and next steps are offered"
  },
  "pref.autoCompact": {
    "zh": "自动压缩",
    "en": "Auto compact"
  },
  "pref.autoUpdate": {
    "zh": "自动更新",
    "en": "Auto update"
  },
  "pref.external": {
    "zh": "允许工作区外路径",
    "en": "Allow external paths"
  },
  "side.model": {
    "zh": "模型",
    "en": "Model"
  },
  "side.provider": {
    "zh": "Provider",
    "en": "Provider"
  },
  "side.mode": {
    "zh": "权限",
    "en": "Permission"
  },
  "side.cwd": {
    "zh": "目录",
    "en": "Directory"
  },
  "side.plan": {
    "zh": "计划模式",
    "en": "Plan mode"
  },
  "side.effort": {
    "zh": "思考",
    "en": "Thinking"
  },
  "side.focus": {
    "zh": "专注模式",
    "en": "Focus mode"
  },
  "side.busy": {
    "zh": "状态",
    "en": "State"
  },
  "side.context": {
    "zh": "上下文",
    "en": "Context"
  },
  "side.usage": {
    "zh": "用量",
    "en": "Usage"
  },
  "side.rounds": {
    "zh": "轮次",
    "en": "Rounds"
  },
  "side.steps": {
    "zh": "步骤",
    "en": "Steps"
  },
  "side.rate": {
    "zh": "速度",
    "en": "Rate"
  },
  "unit.rounds": {
    "zh": "{n}轮",
    "en": "{n} turns"
  },
  "unit.steps": {
    "zh": "{n}步",
    "en": "{n} steps"
  },
  "unit.rate": {
    "zh": "{n} tok/s",
    "en": "{n} tok/s"
  },
  "unit.none": {
    "zh": "—",
    "en": "—"
  },
  "side.todos": {
    "zh": "待办",
    "en": "Todos"
  },
  "side.queue": {
    "zh": "队列",
    "en": "Queue"
  },
  "side.quick": {
    "zh": "快捷",
    "en": "Quick"
  },
  "side.on": {
    "zh": "开",
    "en": "on"
  },
  "side.off": {
    "zh": "关",
    "en": "off"
  },
  "side.none": {
    "zh": "（无）",
    "en": "(none)"
  },
  "mark.user": {
    "zh": ">",
    "en": ">"
  },
  "mark.queued": {
    "zh": ">",
    "en": ">"
  },
  "mark.steer": {
    "zh": ">",
    "en": ">"
  },
  "mark.bash": {
    "zh": "!",
    "en": "!"
  },
  "mark.warn": {
    "zh": "⚑",
    "en": "⚑"
  },
  "mark.thinking": {
    "zh": "●",
    "en": "●"
  },
  "mark.tool": {
    "zh": "●",
    "en": "●"
  },
  "mark.toolFailed": {
    "zh": "✗",
    "en": "✗"
  },
  "mark.result": {
    "zh": "↳",
    "en": "↳"
  },
  "mark.bgTask": {
    "zh": "●",
    "en": "●"
  },
  "mark.bgTaskFailed": {
    "zh": "✗",
    "en": "✗"
  },
  "tool.verb": {
    "zh": "调用",
    "en": "Used"
  },
  "tool.using": {
    "zh": "调用",
    "en": "Using"
  },
  "tool.used": {
    "zh": "调用",
    "en": "Used"
  },
  "chat.thinking": {
    "zh": "思考…",
    "en": "thinking…"
  },
  "tool.compacting": {
    "zh": "正在压缩上下文…",
    "en": "Compacting context…"
  },
  "tool.compacted": {
    "zh": "压缩完成",
    "en": "Compaction complete"
  },
  "tool.compactCancelled": {
    "zh": "压缩取消",
    "en": "Compaction cancelled"
  },
  "tool.moreLines": {
    "zh": "还有 {n} 行，展开",
    "en": "{n} more lines, expand"
  },
  "tool.collapse": {
    "zh": "收起",
    "en": "collapse"
  },
  "tool.noChanges": {
    "zh": "没有改动",
    "en": "no changes"
  },
  "chat.shellMode": {
    "zh": "shell 模式，Enter 执行",
    "en": "shell mode, Enter runs it"
  },
  "status.usage": {
    "zh": "{turns} 轮 | {steps} 步 | {rate} tok/s",
    "en": "{turns} turns | {steps} steps | {rate} tok/s"
  },
  "status.context": {
    "zh": "上下文 {pct}% ({used}/{max})",
    "en": "context {pct}% ({used}/{max})"
  },
  "status.tasksBash": {
    "zh": "[{n} 个任务运行中]",
    "en": "[{n} task(s) running]"
  },
  "status.tasksAgent": {
    "zh": "[{n} 个 agent 运行中]",
    "en": "[{n} agent(s) running]"
  },
  "status.expandTodos": {
    "zh": "展开全部待办",
    "en": "Show every todo"
  },
  "copy.copy": {
    "zh": "复制",
    "en": "copy"
  },
  "copy.copyTitle": {
    "zh": "复制到剪贴板",
    "en": "Copy to clipboard"
  },
  "copy.done": {
    "zh": "已复制",
    "en": "copied"
  },
  "copy.failed": {
    "zh": "复制失败",
    "en": "failed"
  },
  "drawer.close": {
    "zh": "Esc 关闭",
    "en": "esc ✕"
  },
  "tool.args": {
    "zh": "参数",
    "en": "args"
  },
  "queue.steer": {
    "zh": "注入",
    "en": "Steer"
  },
  "queue.steering": {
    "zh": "注入中…",
    "en": "Steering…"
  },
  "queue.steerHint": {
    "zh": "立即注入到正在进行的回合",
    "en": "Inject this into the running turn now"
  },
  "queue.edit": {
    "zh": "编辑",
    "en": "Edit"
  },
  "queue.editHint": {
    "zh": "取回输入框修改，不再排队",
    "en": "Pull it back into the composer to change it"
  },
  "queue.drop": {
    "zh": "移除",
    "en": "Drop"
  },
  "queue.dropHint": {
    "zh": "从队列中删除这条消息",
    "en": "Remove this message from the queue"
  },
  "queue.moreHint": {
    "zh": "… 还有 {n} 条",
    "en": "… +{n} more"
  },
  "queue.hintRunning": {
    "zh": "等待本回合结束",
    "en": "Sent when this turn ends"
  },
  "queue.hintIdle": {
    "zh": "回合结束后依次发送",
    "en": "Sent in order once the turn ends"
  },
  "popover.click": {
    "zh": "点击切换",
    "en": "Click to change"
  },
  "popover.effortLabel": {
    "zh": "思考等级",
    "en": "Thinking Effort"
  },
  "popover.effort": {
    "zh": "思考 {v}",
    "en": "think {v}"
  },
  "popover.off": {
    "zh": "off",
    "en": "off"
  },
  "popover.unknown": {
    "zh": "—",
    "en": "—"
  },
  "modal.approve": {
    "zh": "批准",
    "en": "Approve"
  },
  "modal.reject": {
    "zh": "拒绝",
    "en": "Reject"
  },
  "modal.allow": {
    "zh": "允许",
    "en": "Allow"
  },
  "modal.deny": {
    "zh": "拒绝",
    "en": "Deny"
  },
  "modal.question": {
    "zh": "需要选择",
    "en": "Question"
  },
  "modal.submit": {
    "zh": "提交",
    "en": "Submit"
  },
  "modal.cancel": {
    "zh": "取消",
    "en": "Cancel"
  },
  "modal.other": {
    "zh": "Other",
    "en": "Other"
  },
  "modal.otherHint": {
    "zh": "自己输入答案",
    "en": "Type your own answer"
  },
  "modal.note": {
    "zh": "补充说明",
    "en": "Add a note"
  },
  "modal.noteHint": {
    "zh": "写给整轮问题的补充，可留空",
    "en": "Optional notes for the whole request"
  },
  "modal.next": {
    "zh": "下一题",
    "en": "Next"
  },
  "modal.progress": {
    "zh": "第 {n}/{total} 题",
    "en": "Question {n}/{total}"
  },
  "err.actionFailed": {
    "zh": "操作失败",
    "en": "Action failed"
  },
  "err.unreachable": {
    "zh": "连不上服务：",
    "en": "Cannot reach the server: "
  },
  "err.unauthorized": {
    "zh": "未授权",
    "en": "Unauthorized"
  },
  "http.notFound": {
    "zh": "找不到",
    "en": "not found"
  },
  "http.badMethod": {
    "zh": "不支持该请求方法",
    "en": "method not allowed"
  },
  "http.unauthorized": {
    "zh": "未授权",
    "en": "unauthorized"
  },
  "setting.hint.navigate": {
    "zh": "↑↓ 移动 · Enter 修改 · Tab 切换分类 · /search · Esc 关闭"
  },
  "setting.hint.choose": {
    "zh": "← → 选择 · Enter 保存 · Esc 取消"
  },
  "setting.hint.editor": {
    "zh": "Ctrl+S 保存 · Esc 取消 · Enter 换行 · 方向键移动"
  },
  "setting.value": {
    "zh": "值"
  },
  "setting.tab.all": {
    "zh": "全部"
  },
  "setting.tab.appearance": {
    "zh": "外观"
  },
  "setting.tab.prompt": {
    "zh": "提示"
  },
  "setting.tab.model": {
    "zh": "模型"
  },
  "setting.tab.context": {
    "zh": "上下文"
  },
  "setting.tab.tools": {
    "zh": "工具"
  },
  "setting.tab.advanced": {
    "zh": "高级"
  },
  "setting.group.Display": {
    "zh": "显示"
  },
  "setting.group.Motion": {
    "zh": "动效"
  },
  "setting.group.Performance": {
    "zh": "性能"
  },
  "setting.group.Transcript": {
    "zh": "对话记录"
  },
  "setting.group.System": {
    "zh": "系统"
  },
  "setting.group.Modes": {
    "zh": "模式"
  },
  "setting.group.Provider": {
    "zh": "服务商"
  },
  "setting.group.Delegation": {
    "zh": "委派"
  },
  "setting.group.Thinking": {
    "zh": "思考"
  },
  "setting.group.Compaction": {
    "zh": "压缩"
  },
  "setting.group.Tool results": {
    "zh": "工具结果"
  },
  "setting.group.Sampling": {
    "zh": "采样"
  },
  "setting.group.Updates": {
    "zh": "更新"
  },
  "setting.group.Plugins": {
    "zh": "插件"
  },
  "setting.group.Experimental": {
    "zh": "实验"
  },
  "setting.group.Paths": {
    "zh": "路径"
  },
  "setting.group.Files": {
    "zh": "文件"
  },
  "setting.group.Output": {
    "zh": "输出"
  },
  "setting.group.Web": {
    "zh": "Web"
  },
  "setting.group.Features": {
    "zh": "功能"
  },
  "setting.group.Editor": {
    "zh": "编辑器"
  },
  "setting.group.MCP": {
    "zh": "MCP"
  },
  "setting.group.Diagnostics": {
    "zh": "诊断"
  },
  "setting.label.theme": {
    "zh": "配色主题"
  },
  "setting.hint.theme": {
    "zh": "配色方案。`auto` 跟随终端背景"
  },
  "setting.label.affinity": {
    "zh": "亲和度"
  },
  "setting.hint.affinity": {
    "zh": "代理在任务之外主动多说的程度：高风险时会提醒取舍与下一步，off 只报结果"
  },
  "setting.label.reduced_motion": {
    "zh": "减弱动效"
  },
  "setting.hint.reduced_motion": {
    "zh": "不用扫光和脉冲，适合慢速终端连接，或纯粹出于偏好"
  },
  "setting.label.render_fps": {
    "zh": "渲染帧率"
  },
  "setting.hint.render_fps": {
    "zh": "屏幕重绘的频率。0 表示 1，终端无法以零帧率渲染。越高越流畅，也越费 CPU"
  },
  "setting.label.shimmer_edge": {
    "zh": "扫光边缘"
  },
  "setting.hint.shimmer_edge": {
    "zh": "正在运行的工具名上流动的高亮"
  },
  "setting.label.show_tool_details": {
    "zh": "工具详情"
  },
  "setting.hint.show_tool_details": {
    "zh": "在工具行上显示参数和输出预览"
  },
  "setting.label.save_history": {
    "zh": "保存显示记录"
  },
  "setting.hint.save_history": {
    "zh": "把提示、警告、计划卡片和思考过程存进会话"
  },
  "setting.label.save_thinking": {
    "zh": "保存思考"
  },
  "setting.hint.save_thinking": {
    "zh": "持久化思考块，而不只是可见的回答"
  },
  "setting.label.title_display": {
    "zh": "标题显示"
  },
  "setting.hint.title_display": {
    "zh": "在屏幕顶部显示会话标题栏"
  },
  "setting.label.auto_title": {
    "zh": "自动标题"
  },
  "setting.hint.auto_title": {
    "zh": "让模型根据第一条消息给会话起名"
  },
  "setting.label.cost_currency": {
    "zh": "成本货币"
  },
  "setting.hint.cost_currency": {
    "zh": "/cost 用哪种货币报告"
  },
  "setting.label.cny_per_usd": {
    "zh": "美元兑人民币"
  },
  "setting.hint.cny_per_usd": {
    "zh": "用人民币报告成本时的汇率；0 表示自动获取"
  },
  "setting.label.system_prompt": {
    "zh": "系统提示"
  },
  "setting.hint.system_prompt": {
    "zh": "设置后完全替换内置提示"
  },
  "setting.label.append_system_prompt": {
    "zh": "追加到系统提示"
  },
  "setting.hint.append_system_prompt": {
    "zh": "接在内置提示之后，是两者里更安全的做法"
  },
  "setting.label.plan_instructions": {
    "zh": "计划模式提示"
  },
  "setting.hint.plan_instructions": {
    "zh": "计划模式开启时的额外指引"
  },
  "setting.label.focus_instructions": {
    "zh": "专注模式提示"
  },
  "setting.hint.focus_instructions": {
    "zh": "专注模式开启时的额外指引"
  },
  "setting.label.swarm_instructions": {
    "zh": "群组模式提示"
  },
  "setting.hint.swarm_instructions": {
    "zh": "群组模式开启时的额外指引"
  },
  "setting.label.provider": {
    "zh": "服务商"
  },
  "setting.hint.provider": {
    "zh": "由哪个服务商处理请求"
  },
  "setting.label.model": {
    "zh": "模型"
  },
  "setting.hint.model": {
    "zh": "provider/model，按 config.toml 里的写法"
  },
  "setting.label.default_model": {
    "zh": "默认模型"
  },
  "setting.hint.default_model": {
    "zh": "会话没有指定模型时使用"
  },
  "setting.label.secondary_model": {
    "zh": "副模型"
  },
  "setting.hint.secondary_model": {
    "zh": "用于旁支任务：标题、压缩摘要"
  },
  "setting.label.judge_model": {
    "zh": "判定模型"
  },
  "setting.hint.judge_model": {
    "zh": "effort=auto 时分类每条新请求；为空时使用当前模型"
  },
  "setting.label.subagent_model": {
    "zh": "子 agent 模型"
  },
  "setting.hint.subagent_model": {
    "zh": "Agent 工具使用的模型；为空表示用主模型"
  },
  "setting.label.effort": {
    "zh": "思考等级"
  },
  "setting.hint.effort": {
    "zh": "只提供当前模型声明的等级"
  },
  "settings.judgeModel": {
    "zh": "判定模型",
    "en": "Judge model"
  },
  "settings.judgeModelHint": {
    "zh": "effort=auto 时分类当前请求；为空时调用当前模型",
    "en": "Classify each effort=auto request; empty uses the active model"
  },
  "settings.judgeFallback": {
    "zh": "判定模型失败，改用本地自动档位。请检查 judge_model（{model}）",
    "en": "Judge model failed; using local auto effort. Check judge_model ({model})."
  },
  "setting.label.max_context_tokens": {
    "zh": "上下文窗口"
  },
  "setting.hint.max_context_tokens": {
    "zh": "目录数据不对时覆盖模型的窗口；0 表示使用它提供的值"
  },
  "setting.label.auto_compact": {
    "zh": "自动压缩"
  },
  "setting.hint.auto_compact": {
    "zh": "窗口变满时总结较旧的历史"
  },
  "setting.label.compact_threshold": {
    "zh": "压缩阈值"
  },
  "setting.hint.compact_threshold": {
    "zh": "触发压缩的窗口占比"
  },
  "setting.label.compact_keep_ratio": {
    "zh": "保留比例"
  },
  "setting.hint.compact_keep_ratio": {
    "zh": "压缩后保留当前用量的比例"
  },
  "setting.label.auto_trim": {
    "zh": "自动裁剪"
  },
  "setting.hint.auto_trim": {
    "zh": "从请求里省略旧的工具输出"
  },
  "setting.label.trim_threshold": {
    "zh": "裁剪阈值"
  },
  "setting.hint.trim_threshold": {
    "zh": "触发裁剪的窗口占比"
  },
  "setting.label.trim_keep_ratio": {
    "zh": "保留比例"
  },
  "setting.hint.trim_keep_ratio": {
    "zh": "裁剪后保留工具结果文本的比例，和触发阈值的刻度不同"
  },
  "setting.label.tool_result_max_bytes": {
    "zh": "结果最大字节"
  },
  "setting.hint.tool_result_max_bytes": {
    "zh": "更大的输出写入磁盘，并用指针替代"
  },
  "setting.label.tool_result_preview_bytes": {
    "zh": "预览字节"
  },
  "setting.hint.tool_result_preview_bytes": {
    "zh": "溢出的结果里保留多少内容在行内"
  },
  "setting.label.tool_allow_external_paths": {
    "zh": "允许外部路径"
  },
  "setting.hint.tool_allow_external_paths": {
    "zh": "让文件工具读写工作区之外的路径"
  },
  "setting.label.swarm_mode": {
    "zh": "群组模式"
  },
  "setting.hint.swarm_mode": {
    "zh": "开放 AgentSwarm，用于把工作分给多个子 agent"
  },
  "setting.label.output_style": {
    "zh": "输出风格"
  },
  "setting.hint.output_style": {
    "zh": "覆盖回答写法的命名风格"
  },
  "setting.label.web_search_api_key": {
    "zh": "WebSearch API key"
  },
  "setting.hint.web_search_api_key": {
    "zh": "一行一个 key，按顺序尝试；第一个额度用完就用第二个。可在 https://app.tavily.com 免费获取（登录后从面板复制）。留空则使用无 key 模式，按 IP 限流"
  },
  "setting.label.auto_update": {
    "zh": "自动更新"
  },
  "setting.hint.auto_update": {
    "zh": "启动时和每 30 分钟检查一次 npm"
  },
  "setting.label.experiments": {
    "zh": "实验功能"
  },
  "setting.hint.experiments": {
    "zh": "要启用的功能开关，用逗号分隔"
  },
  "setting.label.telemetry": {
    "zh": "遥测"
  },
  "setting.hint.telemetry": {
    "zh": "发送匿名用量统计"
  },
  "setting.label.vim_mode": {
    "zh": "Vim 模式"
  },
  "setting.hint.vim_mode": {
    "zh": "输入框里的模态按键"
  },
  "setting.label.shell": {
    "zh": "Shell"
  },
  "setting.hint.shell": {
    "zh": "Bash 工具使用的程序；为空表示自动检测"
  },
  "setting.label.mcp_config_path": {
    "zh": "MCP 配置路径"
  },
  "setting.hint.mcp_config_path": {
    "zh": "默认是 ~/.hncode/mcp.json"
  },
  "setting.label.checkpoints_max": {
    "zh": "最大检查点数"
  },
  "setting.hint.checkpoints_max": {
    "zh": "每个会话的文件历史条目上限"
  },
  "setting.label.log_level": {
    "zh": "日志级别"
  },
  "setting.hint.log_level": {
    "zh": "有多少内容写入 session-errors.log"
  },
  "setting.label.probe_timeout_ms": {
    "zh": "探测超时（毫秒）"
  },
  "setting.hint.probe_timeout_ms": {
    "zh": "/doctor --probe 等待回复的时间"
  },
  "setting.label.base_url": {
    "zh": "Base URL"
  },
  "setting.hint.base_url": {
    "zh": "服务商没有指定地址时使用的端点"
  },
  "setting.label.protocol": {
    "zh": "协议"
  },
  "setting.hint.protocol": {
    "zh": "线上的格式；为空时根据服务商推断"
  },
  "setting.label.max_context_size": {
    "zh": "最大上下文大小"
  },
  "setting.hint.max_context_size": {
    "zh": "目录没有窗口数据时的启动默认值；0 表示再次回退"
  },
  "setting.label.max_output_size": {
    "zh": "最大输出大小"
  },
  "setting.hint.max_output_size": {
    "zh": "回答长度的启动默认值；0 表示回退"
  },
  "setting.label.reasoning": {
    "zh": "默认开启思考"
  },
  "setting.hint.reasoning": {
    "zh": "新会话是否默认开启思考"
  },
  "setting.label.plugins_dir": {
    "zh": "插件目录"
  },
  "setting.hint.plugins_dir": {
    "zh": "插件从哪里加载；默认是 ~/.hncode/plugins"
  },
  "setting.label.web_host": {
    "zh": "Web 主机"
  },
  "setting.hint.web_host": {
    "zh": "/web 守护进程绑定的地址"
  },
  "setting.label.web_port": {
    "zh": "Web 端口"
  },
  "setting.hint.web_port": {
    "zh": "全局唯一守护进程的固定端口"
  },
  "tui.help.commands": {
    "zh": "hncode — 命令",
    "en": "hncode — commands"
  },
  "tui.help.matching": {
    "zh": "hncode — 匹配 “{filter}” 的命令",
    "en": "hncode — commands matching \"{filter}\""
  },
  "tui.help.noMatch": {
    "zh": "没有匹配 “{filter}” 的命令。",
    "en": "No command matches \"{filter}\"."
  },
  "tui.help.other": {
    "zh": "其他",
    "en": "Other"
  },
  "tui.help.skillRun": {
    "zh": "运行已安装的技能（Tab 补全名字）",
    "en": "run an installed skill (Tab completes the name)"
  },
  "tui.help.skillImport": {
    "zh": "从文件添加技能，或安装一个仓库里的全部技能",
    "en": "add a skill from a file, or install a repository of them"
  },
  "tui.help.skillOpen": {
    "zh": "打开技能管理器（Tab 切换页签）",
    "en": "open the skill manager (Tab switches tabs)"
  },
  "tui.help.skillInstall": {
    "zh": "从仓库下载一个技能，不经过面板",
    "en": "download one from the repo, without the panel"
  },
  "tui.help.skillRemove": {
    "zh": "删除本地副本",
    "en": "delete the local copy"
  },
  "tui.help.pluginOpen": {
    "zh": "打开插件管理器",
    "en": "open the plugin manager"
  },
  "tui.help.pluginInstall": {
    "zh": "从仓库下载一个插件",
    "en": "download one from the repo"
  },
  "tui.help.groupEveryday": {
    "zh": "常用",
    "en": "Everyday"
  },
  "tui.help.groupSession": {
    "zh": "会话",
    "en": "Session"
  },
  "tui.help.groupContext": {
    "zh": "上下文",
    "en": "Context"
  },
  "tui.help.groupWork": {
    "zh": "工作方式",
    "en": "Work"
  },
  "tui.help.groupExtend": {
    "zh": "扩展",
    "en": "Extend"
  },
  "tui.help.groupDiagnostics": {
    "zh": "诊断",
    "en": "Diagnostics"
  },
  "tui.key.send": {
    "zh": "发送消息",
    "en": "send the message"
  },
  "tui.key.newline": {
    "zh": "插入换行",
    "en": "insert a newline"
  },
  "tui.key.copy": {
    "zh": "复制选中内容（或最后一条回答）",
    "en": "copy the selection (or the last answer)"
  },
  "tui.key.paste": {
    "zh": "粘贴剪贴板（多行粘贴会折叠）",
    "en": "paste the clipboard (multi-line pastes collapse)"
  },
  "tui.key.history": {
    "zh": "输入历史（输入框为空时）· 滚动对话",
    "en": "input history (empty composer) · scroll the chat"
  },
  "tui.key.commands": {
    "zh": "打开命令菜单 · Tab 补全",
    "en": "open the command menu · Tab completes"
  },
  "tui.key.shell": {
    "zh": "输入框为空时：切到 shell 模式（Esc/Backspace 退出）",
    "en": "on an empty prompt: switch to shell mode (Esc/Backspace to leave)"
  },
  "tui.key.esc": {
    "zh": "关闭菜单/对话框 · 中断当前回合",
    "en": "cancel the menu / dialog · interrupt the turn"
  },
  "tui.key.viewOutput": {
    "zh": "在新面板里查看完整的工具输出或回复",
    "en": "open the full tool output or reply in a viewer"
  },
  "tui.key.background": {
    "zh": "把运行中的 Bash 命令转到后台",
    "en": "move a running Bash command to the background"
  },
  "tui.key.steer": {
    "zh": "把排队的内容注入当前回合",
    "en": "steer queued input into the running turn"
  },
  "tui.key.recall": {
    "zh": "取回最后一条排队消息来编辑",
    "en": "recall the last queued message for editing"
  },
  "tui.key.expand": {
    "zh": "展开/收起工具输出和思考",
    "en": "expand/collapse tool output and thinking"
  },
  "tui.key.todo": {
    "zh": "展开/收起待办面板",
    "en": "expand/collapse the todo panel"
  },
  "tui.key.quit": {
    "zh": "退出 hncode",
    "en": "exit hncode"
  },
  "tui.key.tab": {
    "zh": "补全 · 在面板和选项之间切换",
    "en": "complete · switch between panels and options"
  },
  "tui.hint.insertDismiss": {
    "zh": "Enter 或 Tab 插入 · Esc 关闭",
    "en": "Enter or Tab to insert · Esc to dismiss"
  },
  "tui.hint.escClose": {
    "zh": "Esc 关闭",
    "en": "esc to close"
  },
  "tui.hint.typeToSearch": {
    "zh": "输入以搜索",
    "en": "type to search"
  },
  "tui.hint.navSelect": {
    "zh": "↑↓ 移动 · Enter 选择 · Esc 取消",
    "en": "↑↓ navigate · Enter select · Esc cancel"
  },
  "tui.title.addModelTo": {
    "zh": "向 {name} 添加模型"
  },
  "tui.state.thinking": {
    "zh": "思考中",
    "en": "thinking"
  },
  "tui.state.working": {
    "zh": "处理中",
    "en": "working"
  },
  "tui.state.restoring": {
    "zh": "正在恢复 {n} 条消息…",
    "en": "Restoring {n} messages…"
  },
  "tui.state.interrupted": {
    "zh": "已中断",
    "en": "interrupted"
  },
  "tui.state.stopped": {
    "zh": "已停止",
    "en": "stopped"
  },
  "tui.state.done": {
    "zh": "完成",
    "en": "done"
  },
  "tui.state.failed": {
    "zh": "失败",
    "en": "failed"
  },
  "tui.notify.title": {
    "zh": "hncode：任务已完成",
    "en": "hncode: turn finished"
  },
  "tui.notify.body": {
    "zh": "{title} — 用时 {time}",
    "en": "{title} — {time}"
  },
  "tui.notify.bodyPlain": {
    "zh": "用时 {time}",
    "en": "Finished in {time}"
  },
  "tui.notify.question.title": {
    "zh": "hncode：等待你的选择",
    "en": "hncode: waiting for your answer"
  },
  "tui.notify.question.body": {
    "zh": "有一个问题需要你选择，回合已暂停。",
    "en": "A question needs your choice before the turn can continue."
  },
  "tui.placeholder.tasks": {
    "zh": "Ctrl+T 或 /tasks 查看正在运行的 {n} 个任务",
    "en": "Ctrl+T or /tasks to view {n} running task(s)"
  },
  "tui.placeholder.start": {
    "zh": "/help 查看命令 · @ 引用文件",
    "en": "/help for commands · @ to mention a file"
  },
  "cmd.yolo": {
    "zh": "Yolo 模式：工作区内的改动、写入和命令都自动执行；工作区外的路径、危险命令、提问和计划仍会询问"
  },
  "cmd.permission": {
    "zh": "选择权限模式"
  },
  "cmd.settings": {
    "zh": "按区域浏览并修改所有设置"
  },
  "cmd.set": {
    "zh": "按 key 设置一项配置，或列出与默认值不同的项"
  },
  "cmd.sampling": {
    "zh": "查看或设置 temperature、top_p 和 presence_penalty"
  },
  "cmd.plan": {
    "zh": "切换计划模式"
  },
  "cmd.websearch-api": {
    "zh": "编辑 WebSearch 的 API key（一行一个，按顺序尝试）"
  },
  "cmd.focus": {
    "zh": "切换专注模式（先用最小工具集，之后放全部工具）"
  },
  "cmd.auto": {
    "zh": "自动模式：从不打断你，一切都自动执行并自动决定"
  },
  "cmd.ask": {
    "zh": "询问模式：只读操作自动执行，其他动作都先询问"
  },
  "cmd.model": {
    "zh": "切换 LLM 模型"
  },
  "cmd.effort": {
    "zh": "切换思考等级"
  },
  "cmd.provider": {
    "zh": "管理 AI 服务商（增删）"
  },
  "cmd.help": {
    "zh": "显示可用命令和快捷键"
  },
  "cmd.new": {
    "zh": "在当前工作区开始一个新会话"
  },
  "cmd.sessions": {
    "zh": "浏览并恢复会话"
  },
  "cmd.all-sessions": {
    "zh": "浏览所有工作区的会话"
  },
  "cmd.tasks": {
    "zh": "浏览后台任务（全屏面板）"
  },
  "cmd.swarm": {
    "zh": "切换群组模式：把工作拆分给多个并行子 agent"
  },
  "cmd.vibe": {
    "zh": "导演模式：只读和核实，由常驻后台 worker 负责编辑"
  },
  "cmd.ttsr": {
    "zh": "流式规则：回复命中规则时中断，并把规则带上重试"
  },
  "cmd.autolearn": {
    "zh": "实质回合结束后提示模型保存技能和记忆条目"
  },
  "cmd.retry": {
    "zh": "重试上一次失败或被中断的提示"
  },
  "cmd.subagent-model": {
    "zh": "子 agent 用哪个模型，Agent 和 AgentSwarm 都适用（默认是本会话的模型）"
  },
  "cmd.prewalk": {
    "zh": "先用本模型规划，再把实现阶段交给副模型"
  },
  "cmd.compact": {
    "zh": "压缩对话上下文（AI 总结 + 保留最后 20%）"
  },
  "cmd.goal": {
    "zh": "开始或管理一个自主目标"
  },
  "cmd.autoresearch": {
    "zh": "自主优化循环：改代码、跑基准、按指标保留或丢弃"
  },
  "cmd.init": {
    "zh": "从代码库生成或更新 AGENTS.md"
  },
  "cmd.fork": {
    "zh": "把当前会话复制一份，但不切过去"
  },
  "cmd.undo": {
    "zh": "回到更早的一条提示：对话截断，那些回合改过的文件一并还原"
  },
  "cmd.trim": {
    "zh": "立即按保留比例裁剪旧的工具结果（手动）"
  },
  "cmd.auto-trim": {
    "zh": "自动裁剪工具结果：阈值是窗口的比例，keep 是工具结果文本的比例"
  },
  "cmd.title": {
    "zh": "设置或查看会话标题（同时改窗口标题）"
  },
  "cmd.auto-title": {
    "zh": "让模型根据第一条消息给会话起名（会持久化）"
  },
  "cmd.ptc": {
    "zh": "PTC 模式：所有工具调用都走程序化沙箱，不直接调用工具"
  },
  "cmd.status": {
    "zh": "显示当前会话和运行状态"
  },
  "cmd.doctor": {
    "zh": "诊断环境：配置、存储、MCP、hooks、磁盘、git、终端"
  },
  "cmd.memory-profile": {
    "zh": "本次会话的内存都花在哪：文本、工具结果还是工具参数"
  },
  "cmd.usage": {
    "zh": "显示真实 token 用量（服务商上报）和上下文窗口"
  },
  "cmd.stats": {
    "zh": "本会话做过什么：回合数、工具、碰过的文件、耗时和 token"
  },
  "cmd.cost": {
    "zh": "显示本会话花了多少钱，美元或人民币"
  },
  "cmd.context": {
    "zh": "拆解上下文窗口被什么占满"
  },
  "cmd.raw": {
    "zh": "原样显示助手回复：不渲染 Markdown，不自动折行"
  },
  "cmd.reduced-motion": {
    "zh": "用慢速呼吸指示器代替所有动画"
  },
  "cmd.shimmer-edge": {
    "zh": "扫光边缘：cosine（两侧柔和）或 linear（前沿硬）"
  },
  "cmd.output-style": {
    "zh": "套用 ~/.hncode/output-styles/*.md 里的输出风格"
  },
  "cmd.experiments": {
    "zh": "列出或切换尚未完成的功能"
  },
  "cmd.btw": {
    "zh": "在不进入对话的旁支里问一个问题"
  },
  "cmd.recap": {
    "zh": "说说本会话进行到哪了，不改动任何东西"
  },
  "cmd.secondary-model": {
    "zh": "选择旁支问答和回顾用的模型"
  },
  "cmd.replay": {
    "zh": "逐步回放本会话：每一步模型看到的内容"
  },
  "cmd.schedule": {
    "zh": "在运行中的会话上排定的定时提示"
  },
  "cmd.teleport": {
    "zh": "导出或导入本会话，用于另一台机器或另一份代码"
  },
  "cmd.search": {
    "zh": "搜索项目并把命中插入输入框"
  },
  "cmd.find": {
    "zh": "在当前对话内查找文本（Ctrl+F）"
  },
  "cmd.mcp": {
    "zh": "显示 MCP 服务状态"
  },
  "cmd.mcp-config": {
    "zh": "管理 MCP 服务（交互式，或列出/添加/删除）"
  },
  "cmd.statusline": {
    "zh": "配置状态行显示哪些项目"
  },
  "cmd.theme": {
    "zh": "切换配色主题"
  },
  "cmd.keybindings": {
    "zh": "把某个键改映射到另一个键或一条斜杠命令"
  },
  "cmd.agents": {
    "zh": "列出运行中的子 agent，并给他们发消息、中断或关闭"
  },
  "cmd.team": {
    "zh": "带领一个团队：查看并给成员发消息、添加成员、从旧会话打开团队"
  },
  "cmd.files": {
    "zh": "以树状浏览工作区，Enter 插入路径"
  },
  "cmd.checkpoints": {
    "zh": "列出单文件检查点，单独还原某个文件"
  },
  "cmd.save-history": {
    "zh": "把只用于显示的记录（提示、警告、压缩、计划卡片、思考）存进会话"
  },
  "cmd.export-md": {
    "zh": "把当前会话导出为 Markdown 文件"
  },
  "cmd.import-session": {
    "zh": "把一个 Markdown 文件附到提示里，让 AI 直接读，不调用工具"
  },
  "cmd.copy": {
    "zh": "复制最后一条助手消息到剪贴板"
  },
  "cmd.set-system-prompt": {
    "zh": "编辑系统提示，或载入某个模型系列的预设"
  },
  "cmd.personal": {
    "zh": "编辑注入到每条提示里的个人偏好（全局或按项目）"
  },
  "cmd.permissions": {
    "zh": "查看或编辑工具的常驻允许/询问/拒绝规则"
  },
  "cmd.external": {
    "zh": "开关工作区外路径的访问权限（会持久化）"
  },
  "cmd.web": {
    "zh": "把这个会话提供给浏览器（需要令牌，默认只听回环）"
  },
  "cmd.collab": {
    "zh": "把这个会话实时分享给另一个 hncode 窗口"
  },
  "cmd.affinity": {
    "zh": "代理在任务之外主动多说的程度：eager / friendly / focused / calm / blunt"
  },
  "cmd.add-dir": {
    "zh": "添加或列出额外的工作区目录"
  },
  "cmd.move": {
    "zh": "把当前会话移到另一个目录（目录必须存在）"
  },
  "cmd.vim": {
    "zh": "用 $EDITOR 编辑输入框内容（默认 vim），保存后回填"
  },
  "cmd.reload": {
    "zh": "不重启就重新加载配置和插件"
  },
  "cmd.reload-config": {
    "zh": "只重新加载 config.toml 里的设置"
  },
  "cmd.plugins": {
    "zh": "打开插件管理器（已安装 + 仓库里可安装的）"
  },
  "cmd.skills": {
    "zh": "打开技能管理器（已安装 + 仓库里可安装的）"
  },
  "cmd.import-skill": {
    "zh": "从 Markdown 文件添加技能，或安装一个 GitHub 仓库里的全部技能（owner/repo）"
  },
  "cmd.hooks": {
    "zh": "显示已配置的 shell 钩子，或测试其中一个"
  },
  "cmd.git": {
    "zh": "显示仓库状态（分支、改动、远端）"
  },
  "cmd.commit": {
    "zh": "暂存并提交，附一条信息（也可以让 agent 起草）"
  },
  "cmd.branch": {
    "zh": "列出、创建或切换 git 分支"
  },
  "cmd.worktree": {
    "zh": "列出、创建或删除用于并行工作的 git worktree"
  },
  "cmd.pr": {
    "zh": "显示为当前分支开 pull request 的链接"
  },
  "cmd.add": {
    "zh": "暂存改动（默认全部，也可指定路径）"
  },
  "cmd.diff": {
    "zh": "显示未提交的改动"
  },
  "cmd.review": {
    "zh": "让 agent 审查未提交的改动并报告真实问题"
  },
  "cmd.log": {
    "zh": "显示最近的提交"
  },
  "cmd.push": {
    "zh": "推送当前分支（会先问）"
  },
  "cmd.stash": {
    "zh": "暂存改动：list / push / pop"
  },
  "cmd.rebase": {
    "zh": "把当前分支变基到另一个分支（会先问）"
  },
  "cmd.cache": {
    "zh": "开关长稳定前缀的提示缓存（省输入 token）"
  },
  "cmd.time": {
    "zh": "开关把当前时间注入提示词（默认开，关掉可避免暴露时区）"
  },
  "cmd.logout": {
    "zh": "退出已配置的服务商登录"
  },
  "cmd.feedback": {
    "zh": "打开预填好的 GitHub issue（标题 + 正文）"
  },
  "cmd.update": {
    "zh": "检查并安装新版本"
  },
  "cmd.auto-update": {
    "zh": "开关后台自动更新（启动时检查，之后每 30 分钟）"
  },
  "cmd.auto-compact": {
    "zh": "自动上下文压缩：开关，或设置触发/保留比例"
  },
  "cmd.version": {
    "zh": "显示版本信息"
  },
  "cmd.exit": {
    "zh": "退出应用"
  },
  "cmd.lang": {
    "zh": "切换界面语言（zh / en）"
  },
  "cmd.archive": {
    "zh": "归档本会话，或列出、恢复已归档的会话"
  },
  "cmd.fresh": {
    "zh": "重置服务商的流状态，不动对话内容"
  },
  "cmd.advisor": {
    "zh": "查看或设置 advisor 模型（第二步审查每一步的模型）"
  },
  "cmd.pause": {
    "zh": "在下一个安全边界暂停 agent，正在进行的调用会先跑完"
  },
  "cmd.annotate": {
    "zh": "给最后一条回复或某个文件挂笔记，带行锚点放进输入框"
  },
  "… {n} more lines, ctrl+o to expand": "… {n} 行未显示，ctrl+o 展开",
  "… ({n} more lines not shown; press ctrl+e for the whole thing)": "…（{n} 行未显示，ctrl+e 查看全部）",
  "… {n} more line not shown; ctrl+o collapses, ctrl+e shows all of it": "… {n} 行未显示；ctrl+o 收起，ctrl+y 全部显示",
  "… {n} more lines not shown; ctrl+o collapses, ctrl+e shows all of it": "… {n} 行未显示；ctrl+o 收起，ctrl+y 全部显示",
  "… +{n} more (done: {n}) · ctrl+t to expand · drag the top rule to resize": "… 还有 {n} 条（已完成 {n}）· ctrl+t 展开 · 拖动顶部横线调整大小",
  "plan.summary": {
    "zh": "步骤：{steps}   行数：{lines}   涉及文件：{files}",
    "en": "Steps: {steps}   Lines: {lines}   Files mentioned: {files}"
  },
  "plan.andMore": {
    "zh": "… 另有 {n} 个",
    "en": "… and {n} more"
  },
  "keybindings.header": {
    "zh": "快捷键（{n}）— {file}",
    "en": "Keybindings ({n}) — {file}"
  },
  "status.turns": {
    "zh": "{n} 轮",
    "en": "{n} turns"
  },
  "status.turnsOne": {
    "zh": "{n} 轮",
    "en": "{n} turn"
  },
  "status.steps": {
    "zh": "{n} 步",
    "en": "{n} steps"
  },
  "status.stepsOne": {
    "zh": "{n} 步",
    "en": "{n} step"
  },
  "cost": {
    "zh": "花费",
    "en": "cost"
  }
};

export function t(lang, key, vars) {
  const entry = MESSAGES[key];
  if (!entry) return key;
  let s = entry[lang] || entry[DEFAULT_LANG] || entry.en || key;
  if (vars) {
    for (const k of Object.keys(vars)) s = s.split('{' + k + '}').join(String(vars[k]));
  }
  return s;
}

export function catalog(lang) {
  const out = {};
  for (const key of Object.keys(MESSAGES)) out[key] = t(lang, key);
  return out;
}
