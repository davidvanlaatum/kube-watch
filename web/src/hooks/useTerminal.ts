import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'

export type TerminalPod = { name: string; uid: string; containers: string[] }
type TerminalView = { terminal: Terminal; fit: FitAddon }

export function useTerminal(ctx: string, resource: string, item: any, active: boolean) {
  const namespace = item?.metadata?.namespace || ''
  const name = item?.metadata?.name || ''
  const uid = item?.metadata?.uid || ''
  const endpoint = `/api/terminal/${[ctx, resource, namespace, name].map(encodeURIComponent).join('/')}`
  const [pods, setPods] = useState<TerminalPod[]>([])
  const [podUID, setPodUID] = useState('')
  const [container, setContainer] = useState('')
  const [shell, setShell] = useState('/bin/sh')
  const [loading, setLoading] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState('Disconnected')
  const [connected, setConnected] = useState(false)
  const [view, setView] = useState<TerminalView | null>(null)
  const socket = useRef<WebSocket | null>(null)
  const pod = pods.find(p => p.uid === podUID)

  function disconnect() {
    const ws = socket.current
    socket.current = null
    ws?.close()
    setConnected(false)
    setStatus('Disconnected')
  }

  // Keep the terminal and socket above the Drawer: maximizing changes the MUI
  // Drawer variant and remounts its contents. Only the display is reattached.
  useEffect(() => {
    setPods([])
    setPodUID('')
    setContainer('')
    setShell('/bin/sh')
    setError(null)
    setStatus('Disconnected')
    setConnected(false)
    if (!active || !ctx || !namespace || !name) { setView(null); return }
    const terminal = new Terminal({ cursorBlink: true, scrollback: 2000, fontSize: 13, theme: { background: '#101418', foreground: '#e5e7eb' } })
    const fit = new FitAddon()
    terminal.loadAddon(fit)
    const send = (message: object) => {
      if (socket.current?.readyState === WebSocket.OPEN) socket.current.send(JSON.stringify(message))
    }
    const input = terminal.onData(data => send({ type: 'input', data }))
    const resize = terminal.onResize(({ cols, rows }) => send({ type: 'resize', cols, rows }))
    setView({ terminal, fit })
    return () => {
      const ws = socket.current
      socket.current = null
      ws?.close()
      input.dispose()
      resize.dispose()
      terminal.dispose()
    }
  }, [ctx, resource, namespace, name, uid, active])

  useEffect(() => {
    if (!active || !ctx || !namespace || !name) return
    const abort = new AbortController()
    setLoading(true)
    setError(null)
    fetch(endpoint, { signal: abort.signal }).then(async response => {
      if (!response.ok) throw new Error((await response.text()).trim() || `Unable to load terminal targets (${response.status})`)
      return response.json() as Promise<{ pods: TerminalPod[] }>
    }).then(data => {
      if (abort.signal.aborted) return
      setPods(data.pods)
      setPodUID(previous => data.pods.some(p => p.uid === previous) ? previous : data.pods[0]?.uid || '')
    }).catch((err: unknown) => {
      if (!abort.signal.aborted) { setPods([]); setError(err instanceof Error ? err.message : String(err)) }
    }).finally(() => { if (!abort.signal.aborted) setLoading(false) })
    return () => abort.abort()
  }, [active, ctx, endpoint, namespace, name, uid, refresh])

  useEffect(() => {
    if (!pod?.containers.includes(container)) setContainer(pod?.containers[0] || '')
  }, [pod, container])

  function connect() {
    if (!view || !pod || !container || !shell.trim() || socket.current) return
    setError(null)
    setStatus('Connecting…')
    setConnected(true)
    view.terminal.reset()
    const url = new URL(endpoint, window.location.href)
    url.protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    url.search = new URLSearchParams({ pod: pod.name, uid: pod.uid, container, shell: shell.trim() }).toString()
    const ws = new WebSocket(url)
    ws.binaryType = 'arraybuffer'
    socket.current = ws
    let finished = false
    ws.onopen = () => {
      if (socket.current !== ws) return
      setStatus('Connected')
      view.fit.fit()
      ws.send(JSON.stringify({ type: 'resize', cols: view.terminal.cols, rows: view.terminal.rows }))
      view.terminal.focus()
    }
    ws.onmessage = event => {
      if (socket.current !== ws) return
      if (event.data instanceof ArrayBuffer) {
        view.terminal.write(new Uint8Array(event.data))
      } else {
        try {
          const message = JSON.parse(event.data)
          if (message.type === 'exit') {
            finished = true
            setStatus(message.message)
            if (message.code !== 0) setError(message.message)
          }
        } catch { setError('Invalid terminal response') }
      }
    }
    ws.onerror = () => {
      if (socket.current === ws && !finished) setError('Unable to connect. Refresh targets and check pod state, exec permissions, and backend connectivity.')
    }
    ws.onclose = () => {
      if (socket.current !== ws) return
      socket.current = null
      setConnected(false)
      if (!finished) setStatus('Connection closed; Connect starts a new shell')
    }
  }

  return { pods, podUID, setPodUID, container, setContainer, shell, setShell, loading, error, status, connected, view, connect, disconnect, refresh: () => setRefresh(n => n + 1) }
}

export type TerminalSession = ReturnType<typeof useTerminal>
