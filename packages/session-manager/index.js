/**
 * Workspace-scoped ordinary-session tools for DSH.
 *
 * @module @local/dsh-session-manager
 */

import { lstat, mkdir, realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import z from '@deepseek-ai/schemastery'
import {
  defineTool,
  ToolArgsError,
  ToolContextUnavailableError,
} from '@deepseek-ai/dsh-tools'

/** Cordis plugin name. */
export const name = 'session-manager'

/** Host services required by this plugin. */
export const inject = ['tools', 'sessionController', 'workspaceRegistry', 'sessionQuery']

const SCOPE_MODES = ['workspace', 'tree', 'all']
const DEFAULT_LIST_LIMIT = 20
const MAX_LIST_LIMIT = 100
const DEFAULT_WAIT_TIMEOUT_MS = 60_000
const MAX_WAIT_TIMEOUT_MS = 300_000
const MAX_OUTPUT_MESSAGES = 5

/** Live profile-wide access policy for session targets. */
export const Config = z.object({
  scope: z.union(SCOPE_MODES).default('workspace').volatile(),
})

function configuredScopeMode(config) {
  const field = config?.scope
  const value = typeof field?.get === 'function' ? field.get() : field
  return SCOPE_MODES.includes(value) ? value : 'workspace'
}

const TEXT_OUTPUT = {
  schema: { type: 'json' },
  render: (_args, value) => [{
    type: 'text',
    text: typeof value === 'string' ? value : JSON.stringify(value, null, 2),
  }],
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function contextualError(error, signal, message) {
  if (signal.aborted) return error
  return new Error(`${message}: ${messageOf(error)}`, { cause: error })
}

function requireCaller(exec, toolName) {
  if (exec.agent === undefined) {
    throw new ToolContextUnavailableError(`${toolName} requires a calling agent`)
  }
  const cwd = exec.agent.session.header.cwd
  if (cwd === undefined || cwd.length === 0) {
    throw new Error(`${toolName} requires the calling session to have a workspace directory`)
  }
  return { caller: exec.agent, cwd }
}

/** Whether one filesystem path is the root or a descendant of another. */
function isSameOrDescendant(root, candidate) {
  const rel = relative(root, candidate)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

/** Main directory of a Workspace in both the DSH 0.3 and 0.4 Workspace models. */
function workspaceMainDirectory(ctx, workspace) {
  if (workspace.defaultEnvironmentId !== undefined) {
    return ctx.workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)
  }
  if (workspace.path !== undefined) return workspace.path
  throw new Error(`Workspace "${workspace.id}" exposes neither a default environment nor a path`)
}

/** @returns the registered Workspace at the top of the tree containing `current`. */
function findWorkspaceTreeRoot(workspaces, current, directories) {
  let root = current
  const currentDirectory = directories.get(current.id)
  for (const workspace of workspaces) {
    const directory = directories.get(workspace.id)
    if (directory === undefined || !isSameOrDescendant(directory, currentDirectory)) continue
    if (directory.length < directories.get(root.id).length) root = workspace
  }
  return root
}

/**
 * Resolve the configured session scope for one caller.
 *
 * The current Workspace is the one accounting the caller Session, or the
 * Workspace starting at the caller directory when the Session is ungrouped.
 * A session also matches when its header directory is exactly the caller
 * directory, which keeps session_search results addressable. Without either
 * Workspace, tree mode uses the caller directory as a virtual root.
 */
async function resolveScope(ctx, cwd, mode, callerId) {
  const allWorkspaces = ctx.workspaceRegistry.list()
  const workspaceById = new Map(allWorkspaces.map(workspace => [workspace.id, workspace]))
  const mainDirectoryById = new Map()
  for (const workspace of allWorkspaces) {
    mainDirectoryById.set(workspace.id, workspaceMainDirectory(ctx, workspace))
  }
  const workspaceBySessionId = new Map()
  for (const workspace of allWorkspaces) {
    for (const sessionId of workspace.sessionIds) {
      workspaceBySessionId.set(sessionId, workspace)
    }
  }
  let current = workspaceBySessionId.get(callerId)
  if (current === undefined) {
    try {
      current = await ctx.workspaceRegistry.resolveByPath(cwd)
    } catch (error) {
      const code = error !== null && typeof error === 'object' ? error.code : undefined
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error
    }
  }

  let allowedWorkspaces
  let treeRoot
  if (mode === 'all') {
    allowedWorkspaces = allWorkspaces
  } else if (mode === 'tree') {
    if (current !== undefined) {
      treeRoot = findWorkspaceTreeRoot(allWorkspaces, current, mainDirectoryById)
      const rootDirectory = mainDirectoryById.get(treeRoot.id)
      allowedWorkspaces = allWorkspaces.filter(workspace => (
        isSameOrDescendant(rootDirectory, mainDirectoryById.get(workspace.id))
      ))
    } else {
      treeRoot = { path: cwd, title: cwd, virtual: true }
      allowedWorkspaces = allWorkspaces.filter(workspace => (
        isSameOrDescendant(cwd, mainDirectoryById.get(workspace.id))
      ))
    }
  } else {
    allowedWorkspaces = current === undefined ? [] : [current]
  }

  const allowedWorkspaceIds = new Set(allowedWorkspaces.map(workspace => workspace.id))
  const allowedSessionIds = new Set()
  for (const workspace of allowedWorkspaces) {
    for (const sessionId of workspace.sessionIds) allowedSessionIds.add(sessionId)
  }

  return {
    mode,
    callerCwd: cwd,
    current,
    currentMainDirectory: current === undefined ? undefined : mainDirectoryById.get(current.id),
    allWorkspaces,
    mainDirectoryById,
    workspaceById,
    workspaceBySessionId,
    allowedWorkspaces,
    allowedWorkspaceIds,
    allowedSessionIds,
    treeRoot,
  }
}

function inScope(scope, sessionId, cwd) {
  if (scope.mode === 'all') return true
  if (cwd === scope.callerCwd) return true
  return scope.allowedSessionIds.has(sessionId)
}

function scopeModeLabel(mode) {
  switch (mode) {
    case 'tree': return 'Workspace tree'
    case 'all': return 'all Workspaces'
    default: return 'current Workspace'
  }
}

function workspaceCountLabel(count) {
  return `${count} registered Workspace${count === 1 ? '' : 's'}`
}

function formatScope(scope) {
  if (scope.mode === 'all') {
    return `${scopeModeLabel(scope.mode)} — ${scope.allWorkspaces.length} registered Workspace${scope.allWorkspaces.length === 1 ? '' : 's'}, plus ungrouped sessions`
  }
  if (scope.mode === 'tree' && scope.treeRoot !== undefined) {
    const root = scope.treeRoot
    if (root.virtual === true) {
      return `${scopeModeLabel(scope.mode)} — under ${root.path} (${workspaceCountLabel(scope.allowedWorkspaces.length)}; caller is not in a registered Workspace)`
    }
    const rootDirectory = scope.mainDirectoryById.get(root.id)
    return `${scopeModeLabel(scope.mode)} — rooted at "${root.title}" (${root.id}) at ${rootDirectory} (${workspaceCountLabel(scope.allowedWorkspaces.length)})`
  }
  if (scope.current !== undefined) {
    return `${scopeModeLabel(scope.mode)} — "${scope.current.title}" (${scope.current.id}) at ${scope.currentMainDirectory}`
  }
  if (scope.mode === 'workspace') {
    return `current directory — ${scope.callerCwd} (no Workspace accounts this session)`
  }
  return `${scopeModeLabel(scope.mode)} — current directory ${scope.callerCwd}`
}

/** Split a Workspace-relative creation path into safe path segments. */
function childPathSegments(value) {
  if (value.trim().length === 0) {
    throw new ToolArgsError(['path must name a directory beneath the current Workspace'])
  }
  const normalized = value.replaceAll('\\', '/')
  if (isAbsolute(value) || normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
    throw new ToolArgsError(['path must be relative to the current Workspace'])
  }
  const segments = normalized
    .split('/')
    .filter(segment => segment.length > 0 && segment !== '.')
  if (segments.length === 0 || segments.includes('..')) {
    throw new ToolArgsError(['path must name a directory beneath the current Workspace without ".." segments'])
  }
  return segments
}

/**
 * Create missing directories below `root`, refusing a symlink or lexical path
 * that escapes it. The returned path is canonical.
 */
async function ensureChildDirectory(root, segments) {
  const candidate = resolve(root, ...segments)
  if (candidate === root || !isSameOrDescendant(root, candidate)) {
    throw new Error('The requested directory is outside the current Workspace')
  }
  const rootInfo = await stat(root)
  if (!rootInfo.isDirectory()) throw new Error('The current Workspace path is not a directory')

  let existing = candidate
  while (true) {
    try {
      await lstat(existing)
      break
    } catch (error) {
      if (!(error !== null && typeof error === 'object' && error.code === 'ENOENT')) throw error
      if (existing === root) throw new Error('The current Workspace directory is unavailable')
      existing = dirname(existing)
    }
  }

  let canonicalExisting
  try {
    canonicalExisting = await realpath(existing)
  } catch (error) {
    throw new Error(`Cannot resolve the target directory: ${messageOf(error)}`, { cause: error })
  }
  if (!isSameOrDescendant(root, canonicalExisting)) {
    throw new Error('The target directory resolves outside the current Workspace')
  }
  const existingInfo = await stat(canonicalExisting)
  if (!existingInfo.isDirectory()) {
    throw new Error('A path component of the target is not a directory')
  }

  if (existing !== candidate) await mkdir(candidate, { recursive: true })
  const canonical = await realpath(candidate)
  if (!isSameOrDescendant(root, canonical)) {
    throw new Error('The target directory resolves outside the current Workspace')
  }
  const info = await stat(canonical)
  if (!info.isDirectory()) throw new Error('The target path is not a directory')
  return canonical
}

function parseLimit(value) {
  const limit = value ?? DEFAULT_LIST_LIMIT
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIST_LIMIT) {
    throw new ToolArgsError([`limit must be an integer from 1 to ${MAX_LIST_LIMIT}`])
  }
  return limit
}

function parseOffset(value) {
  const offset = value ?? 0
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new ToolArgsError(['offset must be a non-negative safe integer'])
  }
  return offset
}

function parseTimeout(value) {
  const timeout = value ?? DEFAULT_WAIT_TIMEOUT_MS
  if (!Number.isSafeInteger(timeout) || timeout < 1_000 || timeout > MAX_WAIT_TIMEOUT_MS) {
    throw new ToolArgsError([`timeout_ms must be an integer from 1000 to ${MAX_WAIT_TIMEOUT_MS}`])
  }
  return timeout
}

function requireText(value, field) {
  if (value !== undefined && value.trim().length === 0) {
    throw new ToolArgsError([`${field} must contain non-whitespace text`])
  }
  return value
}

async function readTarget(ctx, sessionId, signal) {
  let observation
  try {
    observation = await ctx.sessionQuery.observeSession(sessionId, {
      signal,
      projectionMode: 'none',
    })
  } catch (error) {
    if (error !== null && typeof error === 'object' && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
      throw new Error(`Session "${sessionId}" is not available.`)
    }
    throw error
  }
  try {
    return { header: observation.header, cursor: observation.cursor }
  } finally {
    observation[Symbol.dispose]()
  }
}

async function authorizeTarget(ctx, scope, caller, sessionId, signal, options = {}) {
  if (options.allowSelf === false && sessionId === caller.id) {
    throw new Error('This tool cannot target the calling session.')
  }
  const target = await readTarget(ctx, sessionId, signal)
  if (!inScope(scope, sessionId, target.header.cwd)) {
    throw new Error(
      `Session "${sessionId}" is outside the configured session scope (${formatScope(scope)}).`,
    )
  }
  if (target.header.origin === 'subagent') {
    throw new Error(`Session "${sessionId}" is a subagent session; these tools do not operate on subagent sessions.`)
  }
  if (target.header.origin === 'side') {
    throw new Error(`Session "${sessionId}" is a side conversation; these tools operate on ordinary sessions only.`)
  }
  const archived = ctx.workspaceRegistry.archivedSessionIds.includes(sessionId)
  if (options.allowArchived === false && archived) {
    throw new Error(`Session "${sessionId}" is archived; unarchive it before prompting.`)
  }
  return { ...target, archived }
}

/**
 * A subagent must not prompt, cancel, or archive a session it descends from:
 * that ancestor may be waiting for this subagent to finish.
 */
async function assertNotAncestor(ctx, caller, targetId, signal, action) {
  if (caller.session.header.origin !== 'subagent') return
  let trace
  try {
    trace = await ctx.sessionQuery.traceSession(caller.id, signal)
  } catch (error) {
    if (signal.aborted) throw error
    throw new Error(
      `Cannot verify this subagent session's lineage; refusing to ${action} another session.`,
      { cause: error },
    )
  }
  if (!trace.complete) {
    throw new Error(
      `Cannot verify this subagent session's complete lineage; refusing to ${action} another session.`,
    )
  }
  if (trace.ancestors.some(record => record.header.id === targetId)) {
    throw new Error(`Cannot ${action} an ancestor session that may be waiting for this session.`)
  }
}

async function readTitles(ctx, ids, signal) {
  const titles = new Map()
  if (ids.length === 0) return titles
  const observations = await ctx.sessionQuery.readTitleSnapshots(ids, signal)
  for (const observation of observations) {
    if (observation.status !== 'fulfilled') continue
    const title = observation.value.title?.title
    if (typeof title === 'string' && title.trim().length > 0) {
      titles.set(observation.sessionId, title)
    }
  }
  return titles
}

function formatTime(milliseconds) {
  const date = new Date(milliseconds)
  return Number.isNaN(date.getTime()) ? String(milliseconds) : date.toISOString()
}

function formatSessionList(scope, rows, callerId, page) {
  const lines = [
    `Session scope: ${formatScope(scope)}`,
  ]
  if (scope.current !== undefined && scope.callerCwd !== scope.currentMainDirectory) {
    lines.push(`Caller directory: ${scope.callerCwd}`)
  }
  lines.push(`Sessions in scope: ${page.total}`)
  lines.push('')
  if (rows.length === 0) {
    lines.push(page.total === 0
      ? 'No sessions found in this scope.'
      : `No sessions at offset ${page.offset}.`)
    return lines.join('\n')
  }

  for (const [index, row] of rows.entries()) {
    const labels = [
      row.sessionId === callerId ? 'current' : undefined,
      row.archived ? 'archived' : undefined,
      row.pinned ? 'pinned' : undefined,
      row.summary.blank ? 'blank' : undefined,
    ].filter((value) => value !== undefined)
    const suffix = labels.length === 0 ? '' : ` [${labels.join(', ')}]`
    const title = row.title ?? 'Untitled'
    lines.push(`${page.offset + index + 1}. ${row.sessionId} — ${title}${suffix}`)

    const state = [
      row.summary.running ? 'running' : 'idle',
      row.summary.live ? 'live' : undefined,
      row.summary.persisted ? 'persisted' : undefined,
      row.summary.agentAvailable ? 'agent-ready' : undefined,
    ].filter((value) => value !== undefined)
    lines.push(`   State: ${state.join(', ') || 'unavailable'}`)
    lines.push(`   Updated: ${formatTime(row.summary.updatedAt)}`)
    if (scope.mode !== 'workspace') {
      const workspace = scope.workspaceBySessionId.get(row.sessionId)
      lines.push(workspace === undefined
        ? `   Workspace: ungrouped at ${row.summary.cwd ?? 'unknown'}`
        : `   Workspace: ${workspace.title} (${workspace.id})`)
    }
    if (row.summary.origin !== undefined) lines.push(`   Origin: ${row.summary.origin}`)
    if (row.summary.parentSessionId !== undefined) {
      lines.push(`   Parent: ${row.summary.parentSessionId}`)
    }
  }

  const first = page.offset + 1
  const last = page.offset + rows.length
  if (page.hasMore) {
    lines.push(
      '',
      `Showing ${first}-${last} of ${page.total}. Use offset=${last} to see more.`,
    )
  } else if (page.offset > 0) {
    lines.push('', `Showing ${first}-${last} of ${page.total}.`)
  }
  return lines.join('\n')
}

function formatWorkspaceList(scope, rows, page) {
  const lines = [
    `Session scope: ${formatScope(scope)}`,
    `Workspaces in scope: ${page.total}`,
    '',
  ]
  if (rows.length === 0) {
    lines.push(page.total === 0
      ? 'No registered Workspaces are available in this scope.'
      : `No Workspaces at offset ${page.offset}.`)
    return lines.join('\n')
  }

  for (const [index, workspace] of rows.entries()) {
    const labels = [
      workspace.id === scope.current?.id ? 'current' : undefined,
      scope.treeRoot?.virtual !== true && workspace.id === scope.treeRoot?.id ? 'tree root' : undefined,
    ].filter((value) => value !== undefined)
    const suffix = labels.length === 0 ? '' : ` [${labels.join(', ')}]`
    lines.push(`${page.offset + index + 1}. ${workspace.id} — ${workspace.title}${suffix}`)
    lines.push(`   Main directory: ${scope.mainDirectoryById.get(workspace.id)}`)
    lines.push(`   Session members: ${workspace.sessionIds.length}`)
  }

  const first = page.offset + 1
  const last = page.offset + rows.length
  if (page.hasMore) {
    lines.push('', `Showing ${first}-${last} of ${page.total}. Use offset=${last} to see more.`)
  } else if (page.offset > 0) {
    lines.push('', `Showing ${first}-${last} of ${page.total}.`)
  }
  return lines.join('\n')
}

function assistantText(record) {
  if (record.type !== 'event') return undefined
  const { event } = record
  if (event.type !== 'assistant/message') return undefined
  const content = event.data?.message?.content
  if (!Array.isArray(content)) return undefined
  const text = content
    .filter(block => block !== null && typeof block === 'object' && block.type === 'text')
    .map(block => String(block.text ?? ''))
    .join('')
  return text.trim().length === 0 ? undefined : { seq: event.seq, text }
}

function formatWaitResult(sessionId, wait, attribution) {
  const lines = [`Prompt accepted by session ${sessionId}.`]
  if (wait.reason === 'timeout') {
    lines.push('The wait deadline expired; the target may still be running. Do not resend this prompt automatically.')
  } else if (wait.reason === 'input-required') {
    lines.push('The target needs input before it can continue. Open that session to answer it; do not resend this prompt.')
  }
  if (wait.state.pendingInput.length > 0) {
    lines.push(`Pending input: ${wait.state.pendingInput.join(', ')}. Open that session to answer it.`)
  }
  lines.push(
    `State: ${wait.state.running ? 'running' : 'idle'}${wait.state.active ? '' : ' (inactive)'}`,
  )

  if (!attribution.started) {
    lines.push('', 'This prompt has not started its own turn yet, so no assistant output is attributed to it.')
  } else if (attribution.messages.length === 0) {
    lines.push('', 'No assistant text attributable to this prompt was produced in this window.')
  } else {
    const count = attribution.messages.length
    lines.push('', `Assistant output (${count} message${count === 1 ? '' : 's'}):`)
    for (const [index, message] of attribution.messages.entries()) {
      if (index > 0) lines.push('')
      lines.push(message.text)
    }
  }
  if (wait.output.truncated) {
    lines.push('', `Only the newest ${MAX_OUTPUT_MESSAGES} assistant messages are included.`)
  }
  return lines.join('\n')
}

function promptRequestId(exec, callerId) {
  return `session-manager:${callerId}:${exec.callId}`
}

async function sendPrompt(ctx, callerId, sessionId, text, signal, requestId) {
  await ctx.sessionController.prompt({
    requestId,
    sessionId,
    mode: 'queue',
    content: [
      { type: 'text', text: `Session ${callerId} sent a message: ` },
      { type: 'text', text },
    ],
  }, signal)
}

async function findPromptSequence(ctx, sessionId, requestId, signal) {
  const observation = await ctx.sessionQuery.observeSession(sessionId, {
    signal,
    projectionMode: 'none',
  })
  try {
    for (let index = observation.events.length - 1; index >= 0; index--) {
      const event = observation.events[index]
      if (event.type !== 'user/message') continue
      const source = event.data?.source
      if (source?.kind === 'user' && source.rpcId === requestId) return event.seq
    }
    return undefined
  } finally {
    observation[Symbol.dispose]()
  }
}

async function promptAttribution(ctx, sessionId, wait, requestId, signal) {
  const promptSeq = await findPromptSequence(ctx, sessionId, requestId, signal)
  if (promptSeq === undefined) return { started: false, messages: [] }
  const messages = []
  for (const record of wait.output.records) {
    if (record.type !== 'event' || record.event.seq <= promptSeq) continue
    const message = assistantText(record)
    if (message !== undefined) messages.push(message)
  }
  messages.reverse()
  return { started: true, messages }
}

async function waitForTurn(ctx, sessionId, afterSeq, timeoutMs, signal) {
  return await ctx.sessionController.wait({
    sessionId,
    afterSeq,
    timeoutMs,
    maxMessages: MAX_OUTPUT_MESSAGES,
  }, signal)
}

function actionLabel(action) {
  switch (action) {
    case 'rename': return 'Rename'
    case 'fork': return 'Fork'
    case 'archive': return 'Archive'
    case 'unarchive': return 'Unarchive'
    case 'pin': return 'Pin'
    case 'unpin': return 'Unpin'
    case 'cancel': return 'Cancel'
    default: return 'Manage'
  }
}

/** Register the scope-aware session tools. */
export function apply(ctx, config) {
  const currentMode = () => configuredScopeMode(config)
  ctx.tools.register(defineTool({
    name: 'session_list',
    host: 'independent',
    description: 'List ordinary sessions in the configured session scope. Returns session ids, titles, activity time, running state, origin/parent, archive/pin labels, and Workspace membership when the scope spans more than one Workspace. Subagent and side conversations are omitted; archived sessions are omitted unless include_archived is true. session_search still searches only the caller\'s exact directory; use this list for other scopes, or before session_prompt or session_manage to obtain a session id.',
    parameters: {
      include_archived: {
        type: 'boolean',
        description: 'Include archived sessions in the result. Defaults to false.',
      },
      limit: {
        type: 'integer',
        description: `Maximum sessions to return, from 1 to ${MAX_LIST_LIMIT}. Defaults to ${DEFAULT_LIST_LIMIT}.`,
      },
      offset: {
        type: 'integer',
        description: 'Number of sessions to skip for pagination. Defaults to 0.',
      },
    },
    output: TEXT_OUTPUT,
    isConcurrencySafe: () => true,
    presentCall: () => ({
      card: 'generic',
      kind: 'read',
      title: 'List sessions',
    }),
    async execute(args, exec) {
      const { caller, cwd } = requireCaller(exec, 'session_list')
      const scope = await resolveScope(ctx, cwd, currentMode(), caller.id)
      const limit = parseLimit(args.limit)
      const offset = parseOffset(args.offset)
      const includeArchived = args.include_archived === true
      const signal = exec.signal

      const archivedIds = new Set(ctx.workspaceRegistry.archivedSessionIds)
      const pinnedIds = new Set(ctx.workspaceRegistry.pinnedSessionIds)
      const listed = await ctx.sessionController.list({}, signal)
      const visible = listed.items.filter(item => item.origin !== 'subagent' && item.origin !== 'side'
        && inScope(scope, item.sessionId, item.cwd)
        && (includeArchived || !archivedIds.has(item.sessionId)))

      const total = visible.length
      const hasMore = total > offset + limit
      const pageRows = visible.slice(offset, offset + limit).map(summary => ({
        sessionId: summary.sessionId,
        summary,
        archived: archivedIds.has(summary.sessionId),
        pinned: pinnedIds.has(summary.sessionId),
      }))

      const titles = await readTitles(ctx, pageRows.map(row => row.sessionId), signal)
      for (const row of pageRows) {
        row.title = titles.get(row.sessionId)
      }
      return formatSessionList(scope, pageRows, caller.id, { total, offset, limit, hasMore })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'workspace_list',
    host: 'independent',
    description: 'List registered Workspaces in the configured session scope with their ids, titles, main directories, current/tree-root markers, and session member counts. Use an id as session_create\'s workspace_id.',
    parameters: {
      limit: {
        type: 'integer',
        description: `Maximum Workspaces to return, from 1 to ${MAX_LIST_LIMIT}. Defaults to ${DEFAULT_LIST_LIMIT}.`,
      },
      offset: {
        type: 'integer',
        description: 'Number of Workspaces to skip for pagination. Defaults to 0.',
      },
    },
    output: TEXT_OUTPUT,
    isConcurrencySafe: () => true,
    presentCall: () => ({
      card: 'generic',
      kind: 'read',
      title: 'List workspaces',
    }),
    async execute(args, exec) {
      const { caller, cwd } = requireCaller(exec, 'workspace_list')
      const scope = await resolveScope(ctx, cwd, currentMode(), caller.id)
      const limit = parseLimit(args.limit)
      const offset = parseOffset(args.offset)
      const total = scope.allowedWorkspaces.length
      const rows = scope.allowedWorkspaces.slice(offset, offset + limit)
      return formatWorkspaceList(scope, rows, {
        total,
        offset,
        limit,
        hasMore: total > offset + limit,
      })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'workspace_create',
    host: 'independent',
    description: 'Create or register a Workspace for a directory beneath the main directory of the caller\'s current Workspace. Missing directories are created recursively. path is relative to that main directory, must not be absolute or contain "..", and the resolved directory must remain inside it. The new Workspace joins the current Workspace tree. Returns the Workspace id, title, and main directory. Use only when the user asks to create a new Workspace.',
    parameters: {
      path: {
        type: 'string',
        required: true,
        description: 'Directory path relative to the current Workspace\'s main directory, for example packages/foo. Must not be absolute or contain "..".',
      },
      title: {
        type: 'string',
        description: 'Display title for a newly created Workspace. Ignored when the path is already registered.',
      },
    },
    output: TEXT_OUTPUT,
    presentCall: args => ({
      card: 'generic',
      kind: 'other',
      title: 'Create Workspace',
      rawInput: args.path,
    }),
    async execute(args, exec) {
      const { caller, cwd } = requireCaller(exec, 'workspace_create')
      const scope = await resolveScope(ctx, cwd, currentMode(), caller.id)
      if (scope.current === undefined || scope.currentMainDirectory === undefined) {
        throw new Error('workspace_create requires the calling session to be in a registered Workspace')
      }
      const title = requireText(args.title, 'title')
      const segments = childPathSegments(args.path)
      const canonicalPath = await ensureChildDirectory(scope.currentMainDirectory, segments)
      const existing = ctx.workspaceRegistry.list().find(workspace => (
        workspaceMainDirectory(ctx, workspace) === canonicalPath
      ))
      if (existing !== undefined) {
        return `Workspace "${existing.title}" (${existing.id}) already exists at ${canonicalPath}; title left unchanged.`
      }
      const workspace = await ctx.workspaceRegistry.create(canonicalPath, title)
      return `Created child Workspace "${workspace.title}" (${workspace.id}) at ${workspaceMainDirectory(ctx, workspace)} under "${scope.current.title}" (${scope.current.id}).`
    },
  }))

  ctx.tools.register(defineTool({
    name: 'session_create',
    host: 'independent',
    description: 'Create a new independent ordinary session. Without workspace_id it uses the resolved current Workspace, otherwise the caller directory; workspace_id must name a registered Workspace in the configured session scope. Optionally set a title, send an initial prompt, and wait for the assistant reply. The new session inherits the calling session\'s preset when one is recorded. The target sees the prompt as a user message prefixed with its sender session id. Returns the new session id. Use workspace_list to discover Workspace ids. Use only when the user asks to start a separate session or when work is explicitly meant to run in an independent conversation.',
    parameters: {
      workspace_id: {
        type: 'string',
        description: 'Registered Workspace id from workspace_list. Omit to use the caller\'s current Workspace.',
      },
      title: {
        type: 'string',
        description: 'Title for the new session.',
      },
      prompt: {
        type: 'string',
        description: 'Initial prompt. Omit to create an empty session.',
      },
      wait: {
        type: 'boolean',
        description: 'Wait for the turn after the prompt to become idle or need input. Defaults to true. Ignored without prompt.',
      },
      timeout_ms: {
        type: 'integer',
        description: `Maximum wait in milliseconds, from 1000 to ${MAX_WAIT_TIMEOUT_MS}. Defaults to ${DEFAULT_WAIT_TIMEOUT_MS}.`,
      },
    },
    output: TEXT_OUTPUT,
    presentCall: args => ({
      card: 'generic',
      kind: 'other',
      title: 'Create session',
      ...(args.title === undefined ? {} : { rawInput: args.title }),
      ...(args.prompt === undefined
        ? {}
        : { content: [{ type: 'text', text: args.prompt }] }),
    }),
    async execute(args, exec) {
      const { caller, cwd } = requireCaller(exec, 'session_create')
      const title = requireText(args.title, 'title')
      const prompt = requireText(args.prompt, 'prompt')
      const wait = args.wait ?? true
      const shouldWait = prompt !== undefined && wait
      const timeoutMs = shouldWait ? parseTimeout(args.timeout_ms) : DEFAULT_WAIT_TIMEOUT_MS
      const scope = await resolveScope(ctx, cwd, currentMode(), caller.id)
      const signal = exec.signal

      let targetWorkspace = scope.current
      if (args.workspace_id !== undefined) {
        targetWorkspace = scope.workspaceById.get(args.workspace_id)
        if (targetWorkspace === undefined || !scope.allowedWorkspaceIds.has(targetWorkspace.id)) {
          throw new Error(
            `Workspace "${args.workspace_id}" is not available in the configured session scope (${formatScope(scope)}).`,
          )
        }
      }

      const preset = caller.session.header.agentPreset
      const created = await ctx.sessionController.create({
        ...(targetWorkspace === undefined
          ? { cwd }
          : { workspaceId: targetWorkspace.id }),
        ...(preset === undefined ? {} : { agentPreset: preset }),
      })
      const sessionId = created.sessionId

      if (title !== undefined) {
        try {
          await ctx.sessionController.rename({ sessionId, title })
        } catch (error) {
          throw contextualError(
            error,
            signal,
            `Session "${sessionId}" was created, but renaming failed`,
          )
        }
      }

      const destination = targetWorkspace === undefined
        ? `directory ${cwd}`
        : `Workspace "${targetWorkspace.title}" (${targetWorkspace.id}) at ${scope.mainDirectoryById.get(targetWorkspace.id)}`
      const lines = [`Created session ${sessionId} in ${destination}.`]
      if (title !== undefined) lines.push(`Title: ${title}`)
      if (prompt === undefined) return lines.join('\n')
      const requestId = promptRequestId(exec, caller.id)

      if (!wait) {
        try {
          await sendPrompt(ctx, caller.id, sessionId, prompt, signal, requestId)
        } catch (error) {
          throw contextualError(
            error,
            signal,
            `Session "${sessionId}" was created, but its first prompt could not be accepted`,
          )
        }
        lines.push('', 'Prompt accepted; the session will run it in the background.')
        return lines.join('\n')
      }

      let accepted = false
      let result
      let attribution
      try {
        const target = await readTarget(ctx, sessionId, signal)
        await sendPrompt(ctx, caller.id, sessionId, prompt, signal, requestId)
        accepted = true
        result = await waitForTurn(ctx, sessionId, target.cursor, timeoutMs, signal)
        attribution = await promptAttribution(ctx, sessionId, result, requestId, signal)
      } catch (error) {
        if (!accepted) {
          throw contextualError(
            error,
            signal,
            `Session "${sessionId}" was created, but its first prompt could not be accepted`,
          )
        }
        throw contextualError(
          error,
          signal,
          `Session "${sessionId}" was created and its first prompt was accepted, but waiting failed; do not resend automatically`,
        )
      }
      lines.push('', formatWaitResult(sessionId, result, attribution))
      return lines.join('\n')
    },
  }))

  ctx.tools.register(defineTool({
    name: 'session_prompt',
    host: 'independent',
    description: 'Send a prompt to an existing ordinary session in the configured session scope and optionally wait for assistant text produced by that prompt. The target sees it as a user message prefixed with its sender session id. Rejects the calling session, archived sessions, subagent and side conversations, and sessions outside the scope. Waiting stops at idle, at a pending approval or question, or at the timeout; a timeout does not cancel the target. Use only when the user explicitly asks to send work to that session, and avoid cross-session reply loops.',
    parameters: {
      session_id: {
        type: 'string',
        required: true,
        description: 'Target session id from session_list or session_search.',
      },
      prompt: {
        type: 'string',
        required: true,
        description: 'Prompt to queue for the target session.',
      },
      wait: {
        type: 'boolean',
        description: 'Wait for the turn to become idle or need input. Defaults to true.',
      },
      timeout_ms: {
        type: 'integer',
        description: `Maximum wait in milliseconds, from 1000 to ${MAX_WAIT_TIMEOUT_MS}. Defaults to ${DEFAULT_WAIT_TIMEOUT_MS}.`,
      },
    },
    output: TEXT_OUTPUT,
    presentCall: args => ({
      card: 'generic',
      kind: 'other',
      title: `Prompt session ${args.session_id}`,
      content: [{ type: 'text', text: args.prompt }],
    }),
    async execute(args, exec) {
      const { caller, cwd } = requireCaller(exec, 'session_prompt')
      const prompt = requireText(args.prompt, 'prompt')
      const wait = args.wait ?? true
      const timeoutMs = wait ? parseTimeout(args.timeout_ms) : DEFAULT_WAIT_TIMEOUT_MS
      const scope = await resolveScope(ctx, cwd, currentMode(), caller.id)
      const signal = exec.signal
      const requestId = promptRequestId(exec, caller.id)

      const target = await authorizeTarget(ctx, scope, caller, args.session_id, signal, {
        allowSelf: false,
        allowArchived: false,
      })
      await assertNotAncestor(ctx, caller, args.session_id, signal, 'prompt')

      if (!wait) {
        await sendPrompt(ctx, caller.id, args.session_id, prompt, signal, requestId)
        return `Session ${args.session_id}: prompt accepted; not waiting for the reply.`
      }

      let accepted = false
      let result
      let attribution
      try {
        await sendPrompt(ctx, caller.id, args.session_id, prompt, signal, requestId)
        accepted = true
        result = await waitForTurn(ctx, args.session_id, target.cursor, timeoutMs, signal)
        attribution = await promptAttribution(ctx, args.session_id, result, requestId, signal)
      } catch (error) {
        if (!accepted) throw error
        throw contextualError(
          error,
          signal,
          `Prompt was accepted by session "${args.session_id}", but waiting failed; do not resend automatically`,
        )
      }
      return formatWaitResult(args.session_id, result, attribution)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'session_manage',
    host: 'independent',
    description: 'Manage an existing ordinary session in the configured session scope: rename, fork, archive, unarchive, pin, unpin, or cancel its active turn. The target must be an ordinary session in scope, not a subagent or side conversation. Archiving a running session needs stop=true; a forked session joins the source Workspace. Cancelling an idle or cold session reports that it has no active turn.',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ['rename', 'fork', 'archive', 'unarchive', 'pin', 'unpin', 'cancel'],
        description: 'The management action.',
      },
      session_id: {
        type: 'string',
        required: true,
        description: 'Target session id from session_list or session_search.',
      },
      title: {
        type: 'string',
        description: 'New title when action is rename.',
      },
      at_seq: {
        type: 'integer',
        description: 'Inclusive event sequence to fork at when action is fork. Omit for the latest completed turn.',
      },
      stop: {
        type: 'boolean',
        description: 'When archiving, stop active work instead of refusing. Defaults to false.',
      },
    },
    output: TEXT_OUTPUT,
    presentCall: args => ({
      card: 'generic',
      kind: 'other',
      title: `${actionLabel(args.action)} session ${args.session_id}`,
    }),
    async execute(args, exec) {
      const { caller, cwd } = requireCaller(exec, 'session_manage')
      const title = requireText(args.title, 'title')
      const scope = await resolveScope(ctx, cwd, currentMode(), caller.id)
      const signal = exec.signal
      const destructive = args.action === 'archive' || args.action === 'cancel'

      await authorizeTarget(ctx, scope, caller, args.session_id, signal, {
        allowSelf: !destructive,
      })
      if (destructive) {
        await assertNotAncestor(ctx, caller, args.session_id, signal, args.action)
      }

      switch (args.action) {
        case 'rename': {
          if (title === undefined) {
            throw new ToolArgsError(['title is required when action is rename'])
          }
          const renamed = await ctx.sessionController.rename({
            sessionId: args.session_id,
            title,
          })
          return `Renamed session ${args.session_id} to "${renamed.title}".`
        }
        case 'fork': {
          const forked = await ctx.sessionController.fork({
            sessionId: args.session_id,
            ...(args.at_seq === undefined ? {} : { atSeq: args.at_seq }),
          })
          return `Forked session ${args.session_id} into new session ${forked.sessionId} in the same workspace.`
        }
        case 'archive': {
          await ctx.workspaceRegistry.archiveSession(args.session_id, {
            stopActivity: args.stop === true,
          })
          return `Archived session ${args.session_id}${args.stop === true ? ' and requested its active work to stop' : ''}.`
        }
        case 'unarchive': {
          await ctx.workspaceRegistry.unarchiveSession(args.session_id)
          return `Unarchived session ${args.session_id}.`
        }
        case 'pin': {
          await ctx.workspaceRegistry.pinSession(args.session_id)
          return `Pinned session ${args.session_id}.`
        }
        case 'unpin': {
          await ctx.workspaceRegistry.unpinSession(args.session_id)
          return `Unpinned session ${args.session_id}.`
        }
        case 'cancel': {
          const state = await ctx.sessionController.state({ sessionId: args.session_id }, signal)
          if (!state.running) {
            return `Session ${args.session_id} has no active turn to cancel.`
          }
          const result = await ctx.sessionController.cancel({ sessionId: args.session_id })
          return `Requested cancellation of the active turn in session ${args.session_id}: accepted=${String(result.accepted)}.`
        }
        default: {
          throw new ToolArgsError([`unsupported action "${String(args.action)}"`])
        }
      }
    },
  }))
}
