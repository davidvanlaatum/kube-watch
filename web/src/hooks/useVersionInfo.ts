import { useEffect, useState } from 'react'
import type { VersionInfo } from '../types'

const versionPollInterval = 60 * 60_000
const reloadPage = () => window.location.reload()

export function useVersionInfo(reload = reloadPage) {
  const [versionInfo, setVersionInfo] = useState<VersionInfo | null>(null)

  useEffect(() => {
    let currentBuild: VersionInfo | null = null
    let request: AbortController | undefined

    const fetchVersion = async () => {
      request?.abort()
      request = new AbortController()
      const { signal } = request

      try {
        const response = await fetch('/api/version', { cache: 'no-store', signal })
        if (!response.ok) return
        const info: VersionInfo = await response.json()
        if (signal.aborted || typeof info?.version !== 'string' || !info.version ||
          typeof info.commit !== 'string' || typeof info.date !== 'string') return

        if (import.meta.env.PROD && currentBuild && currentBuild.version !== 'dev' && info.version !== 'dev' &&
          (currentBuild.version !== info.version || currentBuild.commit !== info.commit || currentBuild.date !== info.date)) {
          reload()
          return
        }

        currentBuild = info
        setVersionInfo(info)
      } catch (error) {
        if (!signal.aborted) console.error(error)
      }
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') void fetchVersion()
    }

    void fetchVersion()
    const id = window.setInterval(fetchVersion, versionPollInterval)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      window.clearInterval(id)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      request?.abort()
    }
  }, [reload])

  return versionInfo
}
