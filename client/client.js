/** Browser half: a read-only status chip + panel; writes go through `/syn-dsh … now`. */
window.__ModuleLoader__.load({
  id: 'dsh-syn-config',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const BASE = '/plugins/dsh-syn-config'
    const ACTIONS = [
      { id: 'update', label: '更新计划', url: `${BASE}/plan?action=update`, command: '/syn-dsh update now', primary: true },
      { id: 'doctor', label: '体检', url: `${BASE}/doctor`, command: '/syn-dsh doctor' },
      { id: 'pull', label: '拉取', url: `${BASE}/plan?action=pull`, command: '/syn-dsh pull now' },
      { id: 'push', label: '推送', url: `${BASE}/plan?action=push`, command: '/syn-dsh push now' },
      { id: 'secrets', label: '密钥', url: `${BASE}/secrets`, command: '/syn-dsh secrets scan' },
    ]
    const CSS = `
.syn-panel{position:absolute;bottom:calc(100% + 8px);left:0;z-index:40;width:320px;max-width:82vw;padding:12px;border-radius:14px;background:var(--dsw-alias-bg-layer-1,#1f1f1f);box-shadow:0 10px 28px rgba(0,0,0,.3);color:var(--dsw-alias-label-primary,#e6e6e6);font-size:12px;line-height:17px}
.syn-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px}.syn-path{font-size:10px;opacity:.38;max-width:190px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.syn-state{display:flex;align-items:center;gap:6px;font-size:11px;opacity:.72;margin-bottom:8px}.syn-actions{display:flex;align-items:center;gap:2px;flex-wrap:wrap}
.syn-btn{border:0;background:transparent;color:var(--dsw-alias-label-secondary,#b9b9b9);font:inherit;font-size:12px;line-height:16px;padding:4px 7px;border-radius:7px;cursor:pointer;transition:background .12s,color .12s}
.syn-btn:hover{background:var(--dsw-alias-bg-layer-2,rgba(255,255,255,.07));color:var(--dsw-alias-label-primary,#e6e6e6)}.syn-btn.syn-active{background:var(--dsw-alias-bg-layer-2,rgba(255,255,255,.07));color:var(--dsw-alias-brand-primary,#4f8cff)}
.syn-primary{background:var(--dsw-alias-brand-primary,#4f8cff);color:#fff;padding:4px 12px;font-weight:500;margin-right:4px}
.syn-primary:hover{background:var(--dsw-alias-brand-primary,#4f8cff);filter:brightness(1.05)}
.syn-result{margin-top:9px;color:var(--dsw-alias-label-secondary,#b9b9b9);font-size:11px;line-height:16px;white-space:pre-wrap}
.syn-hint{margin-top:9px;font-size:10.5px;opacity:.45}.syn-cmd{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:7px;font-size:10.5px;color:var(--dsw-alias-label-tertiary,#8a8a8a)}
.syn-cmd code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.syn-copy{border:0;background:transparent;color:inherit;font:inherit;cursor:pointer;padding:2px;opacity:.65}
.syn-copy:hover{opacity:1;color:var(--dsw-alias-brand-primary,#4f8cff)}`
    async function getJson(url, signal) {
      const response = await fetch(url, { signal, headers: { accept: 'application/json' } })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return response.json()
    }
    function useStatus() {
      const [state, setState] = React.useState({ phase: 'loading' })
      const [nonce, setNonce] = React.useState(0)
      React.useEffect(() => {
        const controller = new AbortController()
        let alive = true
        getJson(`${BASE}/status`, controller.signal)
          .then((body) => { if (alive) setState({ phase: 'ready', body }) })
          .catch((error) => { if (alive && error?.name !== 'AbortError') setState({ phase: 'error', message: String(error?.message ?? error) }) })
        return () => { alive = false; controller.abort() }
      }, [nonce])
      return [state, () => setNonce((value) => value + 1)]
    }
    function summary(state) {
      if (state.phase === 'loading') return { color: '#8a8a8a', text: '检查中' }
      // The desktop build can serve the UI over IPC without this route; that is
      // not a failure, so keep the chip neutral instead of red.
      if (state.phase === 'error') return { color: '#8a8a8a', text: '同步就位' }
      const body = state.body
      const branch = body.branch || 'HEAD'
      if (body.repoPresent !== true) return { color: '#ef7272', text: '无仓库' }
      if (body.ok !== true) return { color: '#ef7272', text: '读取失败' }
      const parts = []
      if ((body.ahead ?? 0) > 0) parts.push(`↑${body.ahead}`)
      if ((body.behind ?? 0) > 0) parts.push(`↓${body.behind}`)
      if ((body.dirty ?? 0) > 0) parts.push(`±${body.dirty}`)
      if (parts.length > 0) return { color: '#e0a33e', text: `${branch} ${parts.join(' ')}` }
      return { color: '#51b976', text: `${branch} 已同步` }
    }
    function resultLines(action, body) {
      if (body?.ok === false && typeof body.error === 'string') return [`失败：${body.error}`]
      if (action === 'doctor') {
        const issues = (body.sections ?? []).filter((s) => s.blocking > 0 || s.status === 'warn')
        const rows = issues.slice(0, 2).map((s) => `${s.blocking > 0 ? '❌' : '⚠️'} ${s.title}${s.summary ? ` — ${s.summary}` : ''}`)
        return [`体检 · ${body.fail ?? 0} 阻塞 / ${body.warn ?? 0} 警告`, ...(rows.length > 0 ? rows : ['各节通过'])]
      }
      if (action === 'pull') {
        return [
          `拉取 · ${body.incomingCommits ?? 0} 个远端提交`,
          body.before || body.after ? `${String(body.before ?? '').slice(0, 7)} → ${String(body.after ?? '').slice(0, 7)}` : '',
          (body.mirrors ?? []).map((m) => `${m.name} +${m.added} ~${m.updated} -${m.deleted}`).join(' · '),
        ].filter(Boolean)
      }
      if (action === 'update') {
        const repo = body.repo ?? {}
        const pull = body.pull ?? {}
        const incoming = body.incomingCommits ?? pull.incomingCommits ?? (Array.isArray(repo.incoming) ? repo.incoming.length : 0)
        const reasons = Array.isArray(body.reasons) ? body.reasons : []
        const missing = Array.isArray(body.missingPlugins) ? body.missingPlugins : []
        const secrets = body.secrets ?? {}
        return [
          reasons.length > 0 ? `不可执行 · ${reasons[0]}` : `可执行 · 拉取 ${incoming} 个提交`,
          `缺插件 ${missing.length > 0 ? `${missing.length} 个（${missing.slice(0, 3).join(', ')}）` : '无'}`,
          `密钥 env ${secrets.envPresent ? '✓' : '✗'} · cordis ${secrets.cordisPresent ? '✓' : '✗'}`,
        ]
      }
      if (action === 'push') {
        const c = body.changes ?? {}
        return [
          `+${c.added ?? 0} ~${c.updated ?? 0} -${c.deleted ?? 0} · 技能 ${body.skills ?? 0}`,
          `lint ${body.gates?.lint ? '✓' : '✗'} · redact ${body.gates?.redacted ?? 0} · scan ${body.gates?.scan ? '✓' : '✗'}`,
          body.commit?.created ? `提交 ${body.commit.created}` : body.commit?.unchanged ? '无变更可提交' : '未写入（dry run）',
        ]
      }
      return [`明文命中 ${body.hits ?? 0}`]
    }
    function CopyCommand({ command }) {
      const [copied, setCopied] = React.useState(false)
      const copy = async () => {
        try { await navigator.clipboard.writeText(command); setCopied(true); setTimeout(() => setCopied(false), 1500) } catch { setCopied(false) }
      }
      return h('div', { className: 'syn-cmd' },
        h('code', null, command),
        h('button', { type: 'button', className: 'syn-copy', onClick: copy, 'aria-label': `复制 ${command}` }, copied ? '已复制' : '复制'),
      )
    }
    function StatusChip() {
      const [state, refresh] = useStatus()
      const [open, setOpen] = React.useState(false)
      const [panel, setPanel] = React.useState({ action: '', lines: [], loading: false })
      const [doctor, setDoctor] = React.useState(null)
      const boxRef = React.useRef(null)
      const { color, text } = summary(state)
      React.useEffect(() => {
        if (!open) return undefined
        const controller = new AbortController()
        getJson(`${BASE}/doctor`, controller.signal).then(setDoctor).catch(() => setDoctor(null))
        const onKey = (event) => { if (event.key === 'Escape') setOpen(false) }
        const onClick = (event) => { if (boxRef.current !== null && !boxRef.current.contains(event.target)) setOpen(false) }
        window.addEventListener('keydown', onKey)
        window.addEventListener('mousedown', onClick)
        return () => {
          controller.abort()
          window.removeEventListener('keydown', onKey)
          window.removeEventListener('mousedown', onClick)
        }
      }, [open])
      const run = async (action) => {
        setPanel({ action: action.id, lines: ['读取中…'], loading: true })
        try {
          const body = await getJson(action.url, new AbortController().signal)
          setPanel({ action: action.id, lines: resultLines(action.id, body), loading: false })
        } catch (error) {
          setPanel({ action: action.id, lines: [`读取失败：${String(error?.message ?? error)}`], loading: false })
        }
      }
      const health = doctor === null ? null : doctor.fail > 0 ? `体检 ${doctor.fail} 阻塞` : doctor.warn > 0 ? `体检 ${doctor.warn} 警告` : '体检通过'
      const active = ACTIONS.find((action) => action.id === panel.action)
      const repoPath = state.phase === 'ready' ? (state.body.repoPath ?? '') : ''
      const title = `${repoPath}\n${text}\n点击查看可做的动作`
      return h('div', { ref: boxRef, style: { position: 'relative', display: 'inline-block' } },
        h('button', {
          type: 'button',
          title,
          onClick: () => { setOpen((value) => !value); refresh() },
          style: {
            display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '3px 9px', font: 'inherit',
            fontSize: '12px', lineHeight: '16px', color: 'var(--dsw-alias-label-secondary, #b9b9b9)',
            background: 'var(--dsw-alias-bg-layer-2, rgba(255,255,255,0.06))', border: '0',
            borderRadius: '999px', cursor: 'pointer',
          },
        },
          h('span', { 'aria-hidden': true, style: { width: '7px', height: '7px', borderRadius: '50%', background: color, display: 'inline-block' } }),
          h('span', null, text),
          health === null ? null : h('span', { style: { opacity: 0.6 } }, `· ${health}`),
        ),
        open ? h('div', { className: 'syn-panel' },
          h('style', null, CSS),
          h('div', { className: 'syn-head' },
            h('span', { style: { fontSize: '10.5px', letterSpacing: '.4px', textTransform: 'uppercase', opacity: .45 } }, '配置同步'),
            h('span', { className: 'syn-path', title: repoPath }, repoPath),
          ),
          h('div', { className: 'syn-state' },
            h('span', { style: { width: '6px', height: '6px', borderRadius: '50%', background: color, display: 'inline-block' } }),
            h('span', null, text),
            health === null ? null : h('span', { style: { opacity: 0.55 } }, ` · ${health}`),
          ),
          h('div', { className: 'syn-actions' },
            ...ACTIONS.map((action) => h('button', {
              key: action.id,
              type: 'button',
              className: `syn-btn${action.primary ? ' syn-primary' : ''}${panel.action === action.id && !action.primary ? ' syn-active' : ''}`,
              onClick: () => run(action),
            }, action.label)),
          ),
          panel.action === '' ? h('div', { className: 'syn-hint' }, '主按钮生成更新计划；写操作在输入框执行命令。') : h('div', { className: 'syn-result' }, panel.lines.join('\n')),
          active === undefined ? null : h(CopyCommand, { command: active.command }),
        ) : null,
      )
    }
    return {
      inject: ['slots'],
      apply(ctx) {
        // A missing slot must cost the chip, not the whole client plugin: the
        // host owns the slot table and may rename it between versions.
        try {
          ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
            name: 'conversation.composer.dock',
            id: 'dsh-syn-config-status',
            order: 40,
          }, StatusChip))
        } catch (error) {
          // eslint-disable-next-line no-console -- there is no logger in the browser half
          console.warn(`dsh-syn-config: status chip not mounted (${String(error?.message ?? error)})`)
        }
      },
    }
  },
})
