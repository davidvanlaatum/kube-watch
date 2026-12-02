import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { TerminalSession } from '../hooks/useTerminal'
import { TerminalDetails } from './TerminalDetails'

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {}; disconnect() {} })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function session(overrides: Partial<TerminalSession> = {}): TerminalSession {
  return {
    pods: [{ name: 'web-a', uid: 'a', containers: ['app'] }], podUID: 'a', setPodUID: vi.fn(),
    container: 'app', setContainer: vi.fn(), shell: '/bin/sh', setShell: vi.fn(), loading: false,
    error: null, status: 'Disconnected', connected: false, view: null,
    connect: vi.fn(), disconnect: vi.fn(), refresh: vi.fn(), ...overrides,
  }
}

it('requires available targets and reports loading, empty and forbidden states', () => {
  const { rerender } = render(<TerminalDetails session={session({ pods: [], podUID: '', container: '', loading: true })} />)
  expect(screen.getByRole('button', { name: 'Connect' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Refresh targets' })).toBeDisabled()
  expect(screen.getByRole('status')).toHaveTextContent('Loading terminal targets')
  const refresh = vi.fn()
  rerender(<TerminalDetails session={session({ pods: [], podUID: '', container: '', refresh })} />)
  expect(screen.getByRole('alert')).toHaveTextContent('No running containers available')
  fireEvent.click(screen.getByRole('button', { name: 'Refresh targets' }))
  expect(refresh).toHaveBeenCalledOnce()
  rerender(<TerminalDetails session={session({ error: 'pods is forbidden' })} />)
  expect(screen.getByRole('alert')).toHaveTextContent('pods is forbidden')
})

it('locks the target while connected and reattaches the display without reopening the terminal', () => {
  const element = document.createElement('div')
  element.textContent = 'existing terminal output'
  const open = vi.fn()
  const view = { terminal: { element, open }, fit: { fit: vi.fn() } } as unknown as NonNullable<TerminalSession['view']>
  const current = session({ view })
  const first = render(<TerminalDetails session={current} />)
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  expect(current.connect).toHaveBeenCalledOnce()
  fireEvent.change(screen.getByRole('textbox', { name: 'Shell executable' }), { target: { value: '/bin/bash' } })
  expect(current.setShell).toHaveBeenCalledWith('/bin/bash')
  first.unmount()
  render(<TerminalDetails session={{ ...current, connected: true, status: 'Connected' }} />)
  expect(screen.getByLabelText('Pod terminal')).toContainElement(element)
  expect(open).not.toHaveBeenCalled()
  expect(screen.getByRole('textbox', { name: 'Shell executable' })).toBeDisabled()
  expect(screen.getByRole('combobox', { name: 'Pod' })).toHaveAttribute('aria-disabled', 'true')
  expect(screen.getByRole('button', { name: 'Refresh targets' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
  expect(current.disconnect).toHaveBeenCalledOnce()
})
