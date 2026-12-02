import { useLayoutEffect, useRef } from 'react'
import { Alert, Box, Button, MenuItem, Stack, TextField, Typography } from '@mui/material'
import type { TerminalSession } from '../hooks/useTerminal'

export function TerminalDetails({ session }: { session: TerminalSession }) {
  const host = useRef<HTMLDivElement>(null)
  const { view } = session
  useLayoutEffect(() => {
    if (!view || !host.current) return
    if (view.terminal.element) host.current.appendChild(view.terminal.element)
    else view.terminal.open(host.current)
    const fit = () => {
      if (host.current && host.current.clientWidth > 0 && host.current.clientHeight > 0) view.fit.fit()
    }
    const observer = new ResizeObserver(fit)
    observer.observe(host.current)
    fit()
    return () => observer.disconnect()
  }, [view])
  const pod = session.pods.find(p => p.uid === session.podUID)
  return (
    <Box className="terminal-details">
      <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', flexShrink: 0 }}>
        <TextField select size="small" label="Pod" value={session.podUID} disabled={session.connected || session.loading} onChange={event => session.setPodUID(event.target.value)} sx={{ minWidth: 180 }}>
          {session.pods.map(p => <MenuItem key={p.uid} value={p.uid}>{p.name}</MenuItem>)}
        </TextField>
        <TextField select size="small" label="Container" value={session.container} disabled={session.connected || session.loading} onChange={event => session.setContainer(event.target.value)} sx={{ minWidth: 140 }}>
          {(pod?.containers || []).map(name => <MenuItem key={name} value={name}>{name}</MenuItem>)}
        </TextField>
        <TextField size="small" label="Shell executable" value={session.shell} disabled={session.connected} onChange={event => session.setShell(event.target.value)} sx={{ width: 160 }} />
        {session.connected
          ? <Button onClick={session.disconnect}>Disconnect</Button>
          : <Button onClick={session.connect} disabled={session.loading || !pod || !session.container || !session.shell.trim() || !view}>Connect</Button>}
        <Button onClick={session.refresh} disabled={session.connected || session.loading}>Refresh targets</Button>
      </Stack>
      {session.error && <Alert severity="error">{session.error}</Alert>}
      {!session.loading && !session.error && !session.pods.length && <Alert severity="info">No running containers available. Start a pod, then refresh targets.</Alert>}
      <Typography variant="caption" role="status">{session.loading ? 'Loading terminal targets…' : session.status}. Leaving this tab closes the connection.</Typography>
      <Box ref={host} className="terminal-host" aria-label="Pod terminal" />
    </Box>
  )
}
