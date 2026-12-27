window.__ModuleLoader__.load({
  id: '@local/dsh-session-manager',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'plugin.session-manager'

    const messages = {
      en: {
        summary: 'Session access scope',
        title: 'Session access scope',
        description: 'The same scope limits workspace_list and the target Workspace of session_create. Saved values apply to this profile on the next tool call.',
        workspace: 'Current Workspace',
        workspaceHint: 'The Workspace accounting the calling session (or starting at its directory when ungrouped), plus sessions whose header directory exactly matches the caller directory.',
        tree: 'Workspace tree',
        treeHint: 'The entire registered Workspace tree containing the resolved current Workspace, nested by main directories, including ancestors, siblings, and descendants, plus sessions whose directory exactly matches the caller. If no Workspace resolves, the caller directory becomes a virtual root for every registered Workspace beneath it.',
        all: 'All Workspaces',
        allHint: 'Every ordinary session visible to this deployment, including sessions outside any registered Workspace.',
        note: 'The separate session_search tools still search only the caller\'s exact session directory.',
        save: 'Save',
        discard: 'Discard',
        loading: 'Loading the current scope…',
        unavailable: 'Session scope is unavailable in this profile.',
        saving: 'Saving…',
        saveFailed: 'The scope could not be saved. The previous value remains active.',
      },
      zh: {
        summary: '会话访问范围',
        title: '会话访问范围',
        description: '同一范围也限制 workspace_list 和 session_create 的目标 Workspace。保存后对当前 profile 生效，并在下一次工具调用时使用。',
        workspace: '仅当前 Workspace',
        workspaceHint: '计入调用会话的 Workspace（未归入时使用从调用目录启动的 Workspace），以及会话头目录与调用会话目录完全相同的会话。',
        tree: '当前 Workspace 树',
        treeHint: '包含解析后的当前 Workspace 的整棵已注册 Workspace 树，按主目录嵌套，包含父级、兄弟和后代，并包含会话头目录与调用目录完全相同的会话。如果无法解析 Workspace，则以调用目录作为虚拟树根，包含其下所有已注册 Workspace。',
        all: '全部 Workspace',
        allHint: '当前部署可见的所有普通会话，包括未归入任何已注册 Workspace 的会话。',
        note: '独立的 session_search 工具仍只搜索调用会话所在的精确目录。',
        save: '保存',
        discard: '放弃',
        loading: '正在加载当前范围…',
        unavailable: '当前 profile 无法配置会话范围。',
        saving: '正在保存…',
        saveFailed: '无法保存范围，原值仍然生效。',
      },
    }

    const rootStyle = {
      display: 'flex',
      flexDirection: 'column',
      gap: '10px',
      maxWidth: '680px',
    }
    const titleStyle = {
      fontSize: '13px',
      fontWeight: 600,
      color: 'var(--dsw-alias-label-primary)',
    }
    const hintStyle = {
      margin: 0,
      fontSize: '12px',
      lineHeight: 1.5,
      color: 'var(--dsw-alias-label-secondary)',
    }
    const selectStyle = {
      width: '100%',
      maxWidth: '420px',
      padding: '6px 8px',
      borderRadius: '6px',
      border: '1px solid var(--dsw-alias-border-l2)',
      background: 'var(--dsw-alias-bg-layer-1)',
      color: 'var(--dsw-alias-label-primary)',
      fontSize: '13px',
    }
    const errorStyle = {
      ...hintStyle,
      color: 'var(--dsw-alias-state-error-primary)',
    }
    const actionsStyle = {
      display: 'flex',
      gap: '8px',
    }
    const buttonStyle = {
      padding: '6px 12px',
      borderRadius: '6px',
      border: '1px solid var(--dsw-alias-border-l2)',
      background: 'var(--dsw-alias-bg-layer-1)',
      color: 'var(--dsw-alias-label-primary)',
      fontSize: '13px',
      cursor: 'pointer',
    }
    const primaryButtonStyle = {
      ...buttonStyle,
      borderColor: 'var(--dsw-alias-brand-primary)',
      color: 'var(--dsw-alias-brand-primary)',
    }
    const disabledButtonStyle = {
      opacity: 0.5,
      cursor: 'default',
    }

    function ScopeSettings(props) {
      const { t, view, form } = props
      const current = form?.state?.value?.scope ?? 'workspace'
      const [pending, setPending] = React.useState(current)
      const [saving, setSaving] = React.useState(false)
      const [failed, setFailed] = React.useState(false)
      const id = React.useId()

      React.useEffect(() => {
        setPending(current)
        setFailed(false)
      }, [current])

      if (view === 'summary') return t('summary')
      if (form === undefined) return h('p', { style: hintStyle }, t('loading'))
      if (form.state.status === 'loading') return h('p', { style: hintStyle }, t('loading'))
      if (form.state.status === 'unavailable') return h('p', { style: hintStyle }, t('unavailable'))

      const writable = form.state.writable && !saving
      const dirty = pending !== current
      const options = [
        ['workspace', t('workspace')],
        ['tree', t('tree')],
        ['all', t('all')],
      ]
      const onChange = (event) => {
        const next = event.target.value
        setPending(next)
        setFailed(false)
      }
      const save = () => {
        if (!dirty || !writable) return
        setSaving(true)
        setFailed(false)
        form.mutate([{ op: 'set', path: ['scope'], value: pending }], form.state.revision)
          .then((accepted) => {
            if (!accepted) {
              setFailed(true)
              setPending(current)
            }
          })
          .catch(() => {
            setFailed(true)
            setPending(current)
          })
          .finally(() => setSaving(false))
      }
      const discard = () => {
        if (saving) return
        setPending(current)
        setFailed(false)
      }

      return h('div', { style: rootStyle },
        h('label', { htmlFor: id, style: titleStyle }, t('title')),
        h('p', { style: hintStyle }, t('description')),
        h('select', {
          id,
          style: selectStyle,
          value: pending,
          disabled: !writable,
          'aria-describedby': `${id}-hint ${id}-note`,
          onChange,
        }, options.map(([value, label]) => h('option', { key: value, value }, label))),
        h('p', { id: `${id}-hint`, style: hintStyle }, t(`${pending}Hint`)),
        h('p', { id: `${id}-note`, style: hintStyle }, t('note')),
        h('div', { style: actionsStyle },
          h('button', {
            type: 'button',
            style: {
              ...primaryButtonStyle,
              ...(dirty && writable ? {} : disabledButtonStyle),
            },
            disabled: !dirty || !writable,
            onClick: save,
          }, saving ? t('saving') : t('save')),
          h('button', {
            type: 'button',
            style: {
              ...buttonStyle,
              ...(dirty && !saving ? {} : disabledButtonStyle),
            },
            disabled: !dirty || saving,
            onClick: discard,
          }, t('discard')),
        ),
        failed ? h('p', { style: errorStyle, role: 'alert' }, t('saveFailed')) : null,
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(
          () => ctx.locale.register(NS, messages),
          'session-manager: settings locale',
        )
        ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
          name: 'plugins.row.config',
          key: '@local/dsh-session-manager#session-manager',
          locale: NS,
        }, ScopeSettings))
      },
    }
  },
})
