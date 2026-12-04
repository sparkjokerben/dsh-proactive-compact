window.__ModuleLoader__.load({
  id: '@gooftoken/dsh-proactive-compact',
  factory(require) {
    const React = require('react')
    const { useCallback, useEffect, useMemo, useState, useSyncExternalStore } = React
    const h = React.createElement

    const NS = 'proactive-compact'
    const TAB_ID = '@gooftoken/dsh-proactive-compact/debug'
    const KIND = 'proactive-compact.debug'
    const PROJECTION = 'proactiveCompact'
    const PRESET_ORDERS = [500, 3100, 5000, 10200]
    const COPY = {
      zh: {
        'tab.title': 'Proactive compact',
        'tab.description': '查看当前会话的 preview / 压缩调用，并调整系统提示词位置',
        'panel.title': 'Proactive compact 调试',
        'panel.calls': '调用',
        'panel.previews': '预览',
        'panel.executions': '执行',
        'panel.errors': '错误',
        'panel.empty': '当前会话还没有调用记录',
        'panel.loading': '等待会话统计…',
        'panel.unavailable': '无法读取会话统计',
        'panel.refresh': '刷新',
        'panel.error': '读取失败',
        'panel.pending': '进行中',
        'settings.title': '系统提示词插入',
        'settings.instruction': '插入内容',
        'settings.orders': '预设位置',
        'settings.custom': '额外 order（逗号分隔）',
        'settings.save': '保存',
        'settings.saved': '已保存',
        'settings.failed': '保存失败',
        'settings.unavailable': '设置服务不可用',
        'settings.placeholder': '为 false 时不插入',
        'column.step': '步骤',
        'column.kind': '类型',
        'column.status': '状态',
        'column.context': '上下文',
        'column.note': '备注',
      },
      en: {
        'tab.title': 'Proactive compact',
        'tab.description': 'Usage and prompt placement for the current session',
        'panel.title': 'Proactive compact debug',
        'panel.calls': 'Calls',
        'panel.previews': 'Previews',
        'panel.executions': 'Executions',
        'panel.errors': 'Errors',
        'panel.empty': 'No proactive_compact calls in this session yet',
        'panel.loading': 'Waiting for session stats…',
        'panel.unavailable': 'Session stats are unavailable',
        'panel.refresh': 'Refresh',
        'panel.error': 'Read failed',
        'panel.pending': 'pending',
        'settings.title': 'System-prompt placement',
        'settings.instruction': 'Instruction',
        'settings.orders': 'Preset orders',
        'settings.custom': 'Extra orders (comma separated)',
        'settings.save': 'Save',
        'settings.saved': 'Saved',
        'settings.failed': 'Save failed',
        'settings.unavailable': 'Settings service is unavailable',
        'settings.placeholder': 'Leave empty to insert nothing',
        'column.step': 'Step',
        'column.kind': 'Kind',
        'column.status': 'Status',
        'column.context': 'Context',
        'column.note': 'Note',
      },
    }

    const cell = { padding: '4px 6px', textAlign: 'left', verticalAlign: 'top', borderBottom: '1px solid rgba(127,127,127,.18)' }
    const input = {
      width: '100%', boxSizing: 'border-box', font: 'inherit', fontSize: 12,
      color: 'inherit', background: 'transparent', border: '1px solid rgba(127,127,127,.35)',
      borderRadius: 6, padding: '4px 6px',
    }

    /** Read the session's projection from the shared list mirror, requesting a load on mount. */
    function useProjectionValue(sessionId, sessions) {
      const subscribe = useCallback((listener) => sessions ? sessions.list.subscribe(listener) : () => {}, [sessions])
      const getSnapshot = useCallback(() => {
        if (!sessions || !sessionId) return undefined
        const state = sessions.list.getSnapshot()
        const entry = state && state.projectionsBySession && state.projectionsBySession[sessionId]
        return entry && entry.values ? entry.values[PROJECTION] : undefined
      }, [sessions, sessionId])
      const value = useSyncExternalStore(subscribe, getSnapshot)
      useEffect(() => {
        if (!sessions || !sessionId || typeof sessions.refreshProjections !== 'function') return
        void sessions.refreshProjections(sessionId).catch(() => {})
      }, [sessions, sessionId])
      return value
    }

    /** Read the projection directly through the session remote, independent of cached list loads. */
    function useRemoteProjection(sessionId, remote) {
      const [state, setState] = useState({ value: undefined, error: '' })
      const load = useCallback(async () => {
        if (!sessionId || !remote || !remote.session) {
          setState({ value: undefined, error: 'no-remote' })
          return
        }
        try {
          const result = await remote.session.projections({ sessionId })
          if (!result || !result.ok) {
            setState({ value: undefined, error: (result && result.error && result.error.code) || 'error' })
            return
          }
          const value = result.value && result.value.kind === 'sequenced' && result.value.values
            ? result.value.values[PROJECTION]
            : undefined
          setState({ value, error: value ? '' : 'no-projection' })
        } catch (error) {
          setState({ value: undefined, error: (error && error.message) || String(error) })
        }
      }, [sessionId, remote])
      useEffect(() => { void load() }, [load])
      return { value: state.value, error: state.error, reload: load }
    }

    /** Read and write the plugin's volatile settings form. */
    function useSettingsForm(form) {
      const subscribe = useCallback((listener) => form ? form.subscribe(listener) : () => {}, [form])
      const getSnapshot = useCallback(() => form ? form.getSnapshot() : undefined, [form])
      const snapshot = useSyncExternalStore(subscribe, getSnapshot)
      const write = useCallback(async (ops) => {
        if (!form) return false
        return form.mutate(ops, form.getSnapshot().revision)
      }, [form])
      return { snapshot, write }
    }

    function StatsTable({ view, t }) {
      const calls = view.calls.slice().reverse()
      if (calls.length === 0) return h('div', { style: { opacity: .6, fontSize: 12, padding: '8px 0' } }, t('panel.empty'))
      const head = h('tr', null,
        h('th', { style: cell }, '#'),
        h('th', { style: cell }, t('column.step')),
        h('th', { style: cell }, t('column.kind')),
        h('th', { style: cell }, t('column.status')),
        h('th', { style: cell }, t('column.context')),
        h('th', { style: cell }, t('column.note')))
      const rows = calls.map(call => h('tr', { key: call.callId },
        h('td', { style: cell }, String(call.turn) + ':' + String(call.step)),
        h('td', { style: cell }, call.status === 'preview' ? t('panel.previews') : t('panel.executions')),
        h('td', { style: cell }, call.status === 'pending' ? t('panel.pending') : call.status),
        h('td', { style: cell }, call.percent === undefined ? '—' : `${call.percent}%`),
        h('td', { style: { ...cell, maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
          call.error || call.note || call.reason || call.warning || call.handoff || call.focus || '')))
      return h('table', { style: { width: '100%', borderCollapse: 'collapse', fontSize: 12 } },
        h('thead', null, head),
        h('tbody', null, rows))
    }

    function SettingsEditor({ form, t }) {
      const { snapshot, write } = useSettingsForm(form)
      const value = snapshot && snapshot.value ? snapshot.value : {}
      const [text, setText] = useState('')
      const [selected, setSelected] = useState(PRESET_ORDERS)
      const [custom, setCustom] = useState('')
      const [state, setState] = useState('')
      const [seeded, setSeeded] = useState(false)

      useEffect(() => {
        if (seeded || !snapshot || snapshot.status !== 'ready') return
        const orders = Array.isArray(value.promptOrders) ? value.promptOrders : PRESET_ORDERS
        setText(typeof value.promptInstruction === 'string' ? value.promptInstruction : '')
        setSelected(PRESET_ORDERS.filter(order => orders.includes(order)))
        setCustom(orders.filter(order => !PRESET_ORDERS.includes(order)).join(', '))
        setSeeded(true)
      }, [snapshot, seeded, value])

      if (!form || !snapshot || snapshot.status === 'unavailable') {
        return h('div', { style: { fontSize: 12, opacity: .6 } }, t('settings.unavailable'))
      }

      const save = async () => {
        const extra = custom.split(',').map(part => Number(part.trim())).filter(order => Number.isFinite(order))
        const orders = [...new Set([...selected, ...extra])]
        const ok = await write([
          { op: 'set', path: ['promptInstruction'], value: text },
          { op: 'set', path: ['promptOrders'], value: orders },
        ])
        setState(ok ? t('settings.saved') : t('settings.failed'))
        window.setTimeout(() => setState(''), 2000)
      }

      const toggle = (order) => {
        setSelected(current => current.includes(order) ? current.filter(item => item !== order) : [...current, order])
      }

      const disabled = !snapshot.writable
      return h('div', { style: { display: 'grid', gap: 8, paddingTop: 12, borderTop: '1px solid rgba(127,127,127,.18)' } },
        h('div', { style: { fontWeight: 600, fontSize: 13 } }, t('settings.title')),
        h('label', { style: { display: 'grid', gap: 4, fontSize: 12 } },
          t('settings.instruction'),
          h('textarea', {
            value: text, rows: 4, disabled, style: { ...input, resize: 'vertical' },
            placeholder: t('settings.placeholder'),
            onChange: event => setText(event.target.value),
          })),
        h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 8, fontSize: 12 } },
          PRESET_ORDERS.map(order => h('label', { key: order, style: { display: 'flex', alignItems: 'center', gap: 4 } },
            h('input', {
              type: 'checkbox', checked: selected.includes(order), disabled,
              onChange: () => toggle(order),
            }),
            String(order)))),
        h('label', { style: { display: 'grid', gap: 4, fontSize: 12 } },
          t('settings.custom'),
          h('input', {
            value: custom, disabled, style: input,
            onChange: event => setCustom(event.target.value),
          })),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
          h('button', {
            type: 'button', disabled, onClick: () => { void save() },
            style: { font: 'inherit', fontSize: 12, padding: '4px 12px', borderRadius: 6, border: '1px solid rgba(127,127,127,.35)', background: 'transparent', color: 'inherit', cursor: disabled ? 'default' : 'pointer' },
          }, t('settings.save')),
          h('span', { style: { fontSize: 12, opacity: .7 } }, state)))
    }

    function DebugPanel(props) {
      const t = props.t
      const useSession = props.useSession
      const session = useSession ? useSession(snapshot => snapshot) : undefined
      const sessionId = props.sessionId || (session && session.sessionId)
      const useProjection = props.useProjection
      const projected = useProjection ? useProjection(PROJECTION) : undefined
      const fallback = useProjectionValue(sessionId, props.sessions)
      const remoteState = useRemoteProjection(sessionId, props.remote)
      const view = remoteState.value || (useProjection ? projected : fallback)
      const totals = view ? view.totals : undefined

      return h('section', {
        style: { height: '100%', minHeight: 0, overflow: 'auto', boxSizing: 'border-box', padding: '12px 14px', display: 'grid', alignContent: 'start', gap: 12, fontSize: 13 },
        'aria-label': t('panel.title'),
      },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
          h('span', { style: { fontWeight: 600 } }, t('panel.title')),
          h('button', {
            type: 'button', onClick: () => { void remoteState.reload() },
            style: { font: 'inherit', fontSize: 11, padding: '2px 8px', borderRadius: 6, border: '1px solid rgba(127,127,127,.35)', background: 'transparent', color: 'inherit', cursor: 'pointer' },
          }, t('panel.refresh'))),
        totals
          ? h('div', { style: { display: 'flex', gap: 16, fontSize: 12 } },
              h('span', null, `${t('panel.calls')} ${totals.calls}`),
              h('span', null, `${t('panel.previews')} ${totals.previews}`),
              h('span', null, `${t('panel.executions')} ${totals.executions}`),
              h('span', null, `${t('panel.errors')} ${totals.errors}`))
          : h('div', { style: { fontSize: 12, opacity: .6 } },
              view === undefined
                ? (remoteState.error ? `${t('panel.error')}: ${remoteState.error}` : t('panel.loading'))
                : t('panel.unavailable')),
        view ? h(StatsTable, { view, t }) : null,
        h(SettingsEditor, { form: props.form, t }))
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, COPY), 'proactive-compact: dictionaries')
      const t = ctx.locale.bind(NS)
      ctx.effect(() => ctx.sidebarRightTabs.register({
        id: TAB_ID,
        kind: KIND,
        title: () => t('tab.title'),
        guide: [{ id: 'debug', order: 10, title: () => t('tab.title'), description: () => t('tab.description') }],
      }), 'proactive-compact: debug tab type')

      ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
        name: 'sidebar.right.pane.tab',
        key: TAB_ID,
        locale: NS,
        inject: (sessionId) => ({
          sessionId,
          sessions: ctx.sessions,
          remote: ctx.remote,
          form: ctx.configForms ? ctx.configForms.get('proactive-compact') : undefined,
        }),
      }, DebugPanel))
    }

    return { inject: ['slots', 'locale', 'sessions', 'remote', 'sidebarRight', 'sidebarRightTabs', 'configForms'], apply }
  },
})
