import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useResourceStream } from './useResourceStream'

class MockEventSource {
  static instances: MockEventSource[] = []
  onmessage: ((event: MessageEvent) => void) | null = null
  onerror: ((event: Event) => void) | null = null
  closed = false
  constructor(readonly url: string) { MockEventSource.instances.push(this) }
  close() { this.closed = true }
  emit(data: unknown) { this.onmessage?.({ data: JSON.stringify(data) } as MessageEvent) }
}

const object = (uid: string) => ({ metadata: { uid, name: uid } })
const options = { onReset: vi.fn(), onSelectedDeleted: vi.fn() }
function setup() {
  const hook = renderHook(({ ctx, resource }) => useResourceStream(ctx, resource, options), {
    initialProps: { ctx: 'dev', resource: 'pods' },
  })
  const stream = MockEventSource.instances[0]
  const emit = (type: string, uid: string) => act(() => stream.emit({ type, object: object(uid) }))
  return { ...hook, stream, emit }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(0)
  vi.stubGlobal('EventSource', MockEventSource)
  MockEventSource.instances = []
  vi.clearAllMocks()
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

describe('resource removal grace period', () => {
  it('uses one timer and batches all due rows, then schedules the next deadline', () => {
    const { result, emit } = setup()
    for (const uid of ['a', 'b', 'c']) emit('ADDED', uid)
    emit('DELETED', 'a')
    emit('DELETED', 'b')
    act(() => vi.advanceTimersByTime(1_000))
    emit('DELETED', 'c')
    expect(vi.getTimerCount()).toBe(1)
    expect([...result.current.deletedKeys]).toEqual(['a', 'b', 'c'])
    act(() => vi.advanceTimersByTime(3_999))
    expect(result.current.items.size).toBe(3)
    act(() => vi.advanceTimersByTime(1))
    expect([...result.current.items.keys()]).toEqual(['c'])
    expect([...result.current.deletedKeys]).toEqual(['c'])
    expect(vi.getTimerCount()).toBe(1)
    act(() => vi.advanceTimersByTime(1_000))
    expect(result.current.items.size).toBe(0)
    expect(result.current.deletedKeys.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('collects multiple different deadlines together when the browser timer fires late', () => {
    const { result, emit } = setup()
    emit('ADDED', 'a'); emit('ADDED', 'b')
    emit('DELETED', 'a')
    act(() => vi.advanceTimersByTime(1_000))
    emit('DELETED', 'b')
    // System time can jump forward while a background tab's timer is throttled.
    vi.setSystemTime(10_000)
    act(() => vi.advanceTimersToNextTimer())
    expect(result.current.items.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['ADDED', 'MODIFIED', 'SNAPSHOT'])('cancels removal when the resource returns via %s', type => {
    const { result, stream, emit } = setup()
    emit('ADDED', 'a'); emit('DELETED', 'a')
    act(() => vi.advanceTimersByTime(2_000))
    act(() => stream.emit(type === 'SNAPSHOT' ? { type, objects: [object('a')] } : { type, object: object('a') }))
    expect(result.current.deletedKeys.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    act(() => vi.advanceTimersByTime(10_000))
    expect(result.current.items.has('a')).toBe(true)
  })

  it('retains snapshot removals without extending deadlines on repeated snapshots/deletes', () => {
    const { result, stream, emit } = setup()
    emit('ADDED', 'a')
    act(() => stream.emit({ type: 'SNAPSHOT', objects: [] }))
    expect(result.current.items.has('a')).toBe(true)
    expect(result.current.deletedKeys.has('a')).toBe(true)
    act(() => vi.advanceTimersByTime(4_000))
    emit('DELETED', 'a')
    act(() => stream.emit({ type: 'SNAPSHOT', objects: [] }))
    expect(options.onSelectedDeleted).toHaveBeenCalledExactlyOnceWith('a')
    act(() => vi.advanceTimersByTime(1_000))
    expect(result.current.items.size).toBe(0)
  })

  it('keeps a replacement with the same name and a different UID when the old row expires', () => {
    const { result, stream } = setup()
    const old = { metadata: { uid: 'old', name: 'api' } }
    const replacement = { metadata: { uid: 'new', name: 'api' } }
    act(() => stream.emit({ type: 'SNAPSHOT', objects: [old] }))
    act(() => stream.emit({ type: 'SNAPSHOT', objects: [replacement] }))
    expect(result.current.items.size).toBe(2)
    act(() => vi.advanceTimersByTime(5_000))
    expect([...result.current.items.values()]).toEqual([replacement])
  })

  it.each([{ ctx: 'other', resource: 'pods' }, { ctx: 'dev', resource: 'services' }, { ctx: '', resource: 'pods' }])('cleans up on navigation to %j and ignores old events', props => {
    const { result, stream, emit, rerender, unmount } = setup()
    emit('ADDED', 'a'); emit('DELETED', 'a')
    rerender(props)
    expect(stream.closed).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    expect(result.current.items.size).toBe(0)
    expect(result.current.deletedKeys.size).toBe(0)
    act(() => stream.emit({ type: 'ADDED', object: object('stale') }))
    expect(result.current.items.size).toBe(0)
    if (props.ctx) {
      const nextStream = MockEventSource.instances[1]
      act(() => nextStream.emit({ type: 'ADDED', object: object('b') }))
      act(() => nextStream.emit({ type: 'DELETED', object: object('b') }))
      expect(vi.getTimerCount()).toBe(1)
    }
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('ignores deletion of an unknown resource', () => {
    const { result, emit } = setup()
    emit('DELETED', 'unknown')
    expect(result.current.items.size).toBe(0)
    expect(result.current.deletedKeys.size).toBe(0)
    expect(options.onSelectedDeleted).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
})
