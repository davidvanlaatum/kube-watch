import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useTerminal } from './useTerminal'

const terminals = vi.hoisted(() => [] as any[])
vi.mock('@xterm/xterm', () => ({ Terminal: class {
  cols = 80
  rows = 24
  input: ((data: string) => void) | undefined
  resize: ((size: { cols: number; rows: number }) => void) | undefined
  write = vi.fn()
  reset = vi.fn()
  focus = vi.fn()
  dispose = vi.fn()
  constructor() { terminals.push(this) }
  loadAddon() {}
  onData(callback: (data: string) => void) { this.input = callback; return { dispose: vi.fn() } }
  onResize(callback: (size: { cols: number; rows: number }) => void) { this.resize = callback; return { dispose: vi.fn() } }
} }))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit = vi.fn() } }))

class Socket {
  static OPEN = 1
  static instances: Socket[] = []
  readyState = 0
  binaryType = ''
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: (() => void) | null = null
  onclose: (() => void) | null = null
  send = vi.fn()
  close = vi.fn(() => { this.readyState = 3; this.onclose?.() })
  constructor(public url: URL) { Socket.instances.push(this) }
  open() { this.readyState = 1; this.onopen?.() }
}
const pod = { name: 'api', uid: 'api-uid', containers: ['app', 'sidecar'] }
const item = { metadata: { name: 'web', namespace: 'default', uid: 'web-uid' } }

beforeEach(() => {
  Socket.instances = []
  terminals.length = 0
  vi.stubGlobal('WebSocket', Socket)
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ pods: [pod] }) }))
})
afterEach(() => vi.unstubAllGlobals())

describe('useTerminal', () => {
  it('connects only on request and forwards input, resize and binary output', async () => {
    const { result, unmount } = renderHook(() => useTerminal('dev context', 'deployments', item, true))
    await waitFor(() => expect(result.current.container).toBe('app'))
    expect(Socket.instances).toHaveLength(0)
    act(() => { result.current.setContainer('sidecar'); result.current.setShell('/bin/bash') })
    act(() => result.current.connect())
    const ws = Socket.instances[0]
    expect(ws.url.pathname).toBe('/api/terminal/dev%20context/deployments/default/web')
    expect(ws.url.searchParams.get('pod')).toBe('api')
    expect(ws.url.searchParams.get('uid')).toBe('api-uid')
    expect(ws.url.searchParams.get('container')).toBe('sidecar')
    expect(ws.url.searchParams.get('shell')).toBe('/bin/bash')
    act(() => ws.open())
    expect(result.current.status).toBe('Connected')
    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({ type: 'resize', cols: 80, rows: 24 }))
    act(() => {
      terminals[0].input('\x03')
      terminals[0].resize({ cols: 100, rows: 40 })
      ws.onmessage?.({ data: new Uint8Array([65, 66]).buffer })
    })
    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({ type: 'input', data: '\x03' }))
    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({ type: 'resize', cols: 100, rows: 40 }))
    expect(terminals[0].write).toHaveBeenCalledWith(new Uint8Array([65, 66]))
    unmount()
    expect(ws.close).toHaveBeenCalledOnce()
    expect(terminals[0].dispose).toHaveBeenCalledOnce()
  })

  it('does not reconnect automatically and preserves an exit result', async () => {
    const { result } = renderHook(() => useTerminal('dev', 'pods', item, true))
    await waitFor(() => expect(result.current.container).toBe('app'))
    act(() => result.current.connect())
    const ws = Socket.instances[0]
    act(() => { ws.open(); ws.onmessage?.({ data: JSON.stringify({ type: 'exit', code: 7, message: 'Shell exited with status 7' }) }); ws.close() })
    expect(result.current.connected).toBe(false)
    expect(result.current.status).toBe('Shell exited with status 7')
    expect(result.current.error).toBe('Shell exited with status 7')
    expect(Socket.instances).toHaveLength(1)
    act(() => result.current.connect())
    expect(Socket.instances).toHaveLength(2)
    act(() => result.current.disconnect())
    expect(Socket.instances[1].close).toHaveBeenCalledOnce()
    expect(result.current.status).toBe('Disconnected')
  })

  it('closes sessions on tab, resource UID and context changes and ignores old events', async () => {
    const { result, rerender } = renderHook(({ ctx, active, uid }) => useTerminal(ctx, 'pods', { metadata: { ...item.metadata, uid } }, active), { initialProps: { ctx: 'dev', active: true, uid: 'first' } })
    await waitFor(() => expect(result.current.container).toBe('app'))
    act(() => result.current.connect())
    const ws = Socket.instances[0]
    act(() => ws.open())
    rerender({ ctx: 'dev', active: true, uid: 'replacement' })
    expect(ws.close).toHaveBeenCalledOnce()
    expect(terminals[0].dispose).toHaveBeenCalledOnce()
    act(() => { ws.onerror?.(); ws.onmessage?.({ data: JSON.stringify({ type: 'exit', code: -1, message: 'stale' }) }) })
    expect(result.current.error).toBeNull()
    await waitFor(() => expect(result.current.container).toBe('app'))
    act(() => result.current.connect())
    rerender({ ctx: 'prod', active: false, uid: 'replacement' })
    expect(Socket.instances[1].close).toHaveBeenCalledOnce()
    expect(result.current.view).toBeNull()
  })

  it('surfaces target errors and refreshes without starting a shell', async () => {
    vi.mocked(fetch).mockResolvedValueOnce({ ok: false, status: 403, text: async () => 'pods is forbidden' } as Response)
    const { result } = renderHook(() => useTerminal('dev', 'pods', item, true))
    await waitFor(() => expect(result.current.error).toBe('pods is forbidden'))
    expect(result.current.pods).toHaveLength(0)
    act(() => result.current.refresh())
    await waitFor(() => expect(result.current.container).toBe('app'))
    expect(result.current.error).toBeNull()
    expect(Socket.instances).toHaveLength(0)
  })
})
