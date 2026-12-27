# Session manager

Compatibility: DSH 0.3.0-alpha.1 through 0.3.x and 0.4.0-alpha.1 through 0.4.x (`engines.dsh: ^0.3.0-alpha.1 || ^0.4.0-alpha.1`). Both the 0.3 single-directory Workspace model and the 0.4 environment/main-directory model are handled. The Host and Client APIs this plugin uses were checked against 0.3.0-alpha.1, 0.3.0-rc.1, 0.3.0-rc.4, and 0.4.0-rc.1; runtime verification was on 0.3.0-rc.4 before this migration and on 0.4.0-rc.1 after it.

Adds six model-callable tools for ordinary sessions and child Workspaces:

| Tool | Purpose |
|---|---|
| `session_list` | List sessions in the configured scope, with title, activity, running state, archive/pin state, Workspace membership, `limit`, and `offset`. |
| `workspace_list` | List registered Workspaces in the configured scope with id, title, main directory, current/tree-root markers, and session member count. |
| `workspace_create` | Create or register a child Workspace from a directory beneath the current Workspace's main directory, creating missing directories recursively. |
| `session_create` | Create a new ordinary session in the caller's current Workspace or in a target Workspace in scope, optionally with a title, an initial prompt, and a wait for the reply. |
| `session_prompt` | Send a prompt to an existing session in scope and optionally wait for assistant text produced by that prompt. |
| `session_manage` | Rename, fork, archive, unarchive, pin, unpin, or cancel an active turn. |

## Scope setting

The profile-wide scope is a plugin option. Open **Plugins**, open the **Session manager** bundle, and select the `session-manager` row. The `Workspace Tree` view in the sidebar is independent of this setting; this option controls what the tools may see and operate on.

| Value | Meaning |
|---|---|
| `workspace` (default) | The Workspace accounting the calling Session, or the Workspace starting at its directory when the Session is ungrouped, plus sessions whose header `cwd` exactly matches the caller directory. |
| `tree` | The entire registered Workspace tree containing the resolved current Workspace, nested by main directories, including ancestors, siblings, and descendants, plus exact-directory matches. If no Workspace resolves, the caller directory is used as a virtual tree root. |
| `all` | Every ordinary session visible to this deployment, including sessions outside any registered Workspace. |

The session scope is a ceiling: session tools accept no scope argument that widens it. `workspace_list` and `session_create` both follow it. The current Workspace resolves from Session membership first, then from the Workspace starting at the caller directory. `session_create` without `workspace_id` uses that Workspace when resolved, otherwise the caller directory; with `workspace_id` it may target only a registered Workspace in scope.

`workspace_create` is separate from the session scope. It requires the caller to resolve to a registered Workspace, accepts a Workspace-relative path beneath that Workspace's main directory, refuses absolute paths, `..` segments, and symlink escapes, and then creates and registers the directory. The new Workspace joins the current Workspace tree.

The existing `session_search`, `session_event_search`, `session_trace`, and event-read tools are separate. They remain limited to the caller's exact directory and do not follow this plugin setting.

## Prompt delivery and management

Prompts go through the Session Controller's normal queue path and are recorded as user-role messages prefixed with `Session <caller session id> sent a message: `. The target model can see which session sent the prompt, but the message source is still a user message. Use `session_create` or `session_prompt` only when the user asks for a separate session or explicitly asks to send work to a session, and avoid automatic cross-session reply loops.

Waiting stops at idle, at a pending approval or question, or at the configured timeout. Results state that the prompt was accepted, distinguish assistant output produced after that prompt from older output, and warn against resending after a timeout or pending-input result. A timeout does not cancel the target. Prompting, cancelling, or archiving the calling session itself is rejected; renaming, forking, pinning, and unpinning it remain allowed. Subagent and side conversations are not operated on. There is no permanent delete; archive hides a session from grouping surfaces.

The built-in `session_send_message` is a separate disabled-by-default capability: it steers an agent-attributed message without waiting or applying this plugin's scope. Do not enable both without deciding which one should handle cross-session messages.

## 中文

兼容范围：DSH 0.3.0-alpha.1 到 0.3.x，以及 0.4.0-alpha.1 到 0.4.x（`engines.dsh: ^0.3.0-alpha.1 || ^0.4.0-alpha.1`）。同时兼容 0.3 的单目录 Workspace 模型和 0.4 的 environment/主目录模型。所用 Host/Client API 已对照 0.3.0-alpha.1、0.3.0-rc.1、0.3.0-rc.4 与 0.4.0-rc.1 的发布包检查；迁移前已在 0.3.0-rc.4 上完成运行时验证，迁移后已在 0.4.0-rc.1 上完成运行时验证。

该插件为普通会话和子 Workspace 增加六个模型可用工具：

- `session_list`：按配置范围列出会话，显示标题、活跃时间、运行状态、归档与置顶状态、所属 Workspace，并支持 `limit`、`offset` 分页。
- `workspace_list`：列出范围内已注册的 Workspace，包含 id、标题、主目录、当前与树根标记以及会话成员数量。
- `workspace_create`：从当前 Workspace 主目录下的目录创建或注册子 Workspace，并递归创建缺失目录。
- `session_create`：在调用会话的当前 Workspace 或范围内指定 Workspace 创建会话，可选标题、首条提示，以及等待回复。
- `session_prompt`：向范围内已有会话发送提示，可选等待该提示产生的助手文本。
- `session_manage`：重命名、分叉、归档、取消归档、置顶、取消置顶或取消当前运行。

范围是 profile 级插件选项：打开 **插件（Plugins）**，进入 **会话管理（Session manager）** 插件包，选择 `session-manager` 行。侧边栏的“工作区树”视图与该选项互不影响；该选项只决定工具可见和可操作的会话范围。

| 值 | 含义 |
|---|---|
| `workspace`（默认） | 计入调用会话的 Workspace；如果调用会话未归入 Workspace，则使用从调用目录启动的 Workspace，并包含会话头 `cwd` 与调用会话目录完全相同的会话。 |
| `tree` | 包含解析后的当前 Workspace 的整棵已注册 Workspace 树，按主目录嵌套，包含父级、兄弟和后代，并兼容精确目录匹配。如果无法解析 Workspace，则以调用目录作为虚拟树根。 |
| `all` | 当前部署可见的所有普通会话，包括未归入任何已注册 Workspace 的会话。 |

会话范围是上限，会话工具不能通过参数放宽。`workspace_list` 和 `session_create` 同样遵循该范围；当前 Workspace 先按会话成员关系解析，再按从调用目录启动的 Workspace 解析。`session_create` 不带 `workspace_id` 时，解析到 Workspace 就使用它，否则使用调用目录；带 `workspace_id` 时只能选择范围内已注册的 Workspace。

`workspace_create` 独立于会话范围。它要求调用会话解析到一个已注册 Workspace，接受该 Workspace 主目录下的 Workspace 相对路径，拒绝绝对路径、`..` 段和符号链接逃逸，然后创建并注册目录。新的 Workspace 会加入当前 Workspace 树。

现有的 `session_search`、`session_event_search`、`session_trace` 和事件读取工具是独立能力，仍只限调用会话的精确目录，不跟随该插件设置。

提示通过 Session Controller 的正常排队路径发送，记录为带 `Session <调用会话 id> sent a message: ` 前缀的 user 消息。目标模型能看到发送会话 id，但消息来源仍是 user 消息。仅在用户要求创建独立会话或明确要求向某会话发送工作时使用，并避免跨会话自动循环回复。等待会在空闲、遇到审批/提问或超时时返回；结果会说明提示已被接受、区分该提示之后产生的助手文本与更早输出，并在超时或等待输入时提醒不要重复发送。超时不会取消目标会话。对当前会话本身进行提示、取消或归档会被拒绝，但允许重命名、分叉、置顶或取消置顶当前会话。不支持操作子代理或侧边会话。没有永久删除，归档会从分组视图中隐藏会话。

内置的 `session_send_message` 是另一个默认关闭的能力：它投递带代理来源的消息，不等待，也不应用本插件的范围。不要在没有确定跨会话消息归属的情况下同时启用两者。
