import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VersionInfo } from '../types'
import { useVersionInfo } from './useVersionInfo'

const release: VersionInfo = { version: 'v1.0.0', commit: 'abc', date: '2026-07-08', updateAvailable: false }
const hour = 60 * 60_000

describe('useVersionInfo', () => {
  let version: VersionInfo
  let status: number
  const reload = vi.fn()

  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubEnv('PROD', true)
    version = release
    status = 200
    reload.mockClear()
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(version), { status })))
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('keeps the last status during a failed poll and reloads after a running build changes', async () => {
    const { result } = renderHook(() => useVersionInfo(reload))
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(result.current).toEqual(release)

    status = 503
    await act(() => vi.advanceTimersByTimeAsync(hour - 1))
    expect(fetch).toHaveBeenCalledTimes(1)
    await act(() => vi.advanceTimersByTimeAsync(1))
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(result.current).toEqual(release)
    expect(reload).not.toHaveBeenCalled()

    status = 200
    version = { ...release, commit: 'def' }
    await act(() => vi.advanceTimersByTimeAsync(hour))
    expect(reload).toHaveBeenCalledOnce()
  })

  it('updates the reported version across transitions involving a development backend', async () => {
    version = { ...release, version: 'dev', commit: 'unknown', date: 'unknown' }
    const { result } = renderHook(() => useVersionInfo(reload))
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(result.current?.version).toBe('dev')

    const dev = version
    version = release
    await act(() => vi.advanceTimersByTimeAsync(hour))
    expect(result.current).toEqual(release)

    version = dev
    await act(() => vi.advanceTimersByTimeAsync(hour))
    expect(result.current).toEqual(dev)
    expect(reload).not.toHaveBeenCalled()
  })
})
