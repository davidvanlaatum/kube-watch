import { useEffect, useRef, useState } from 'react'
import { objectKey } from '../resourceUtils'
import type { Envelope } from '../types'

const REMOVAL_DELAY_MS = 5_000

type ResourceStreamOptions = {
  onReset: () => void
  onSelectedDeleted: (key: string) => void
}

export function useResourceStream(ctx: string, resource: string, { onReset, onSelectedDeleted }: ResourceStreamOptions) {
  const [items, setItems] = useState<Map<string, any>>(new Map())
  const [deletedKeys, setDeletedKeys] = useState<ReadonlySet<string>>(new Set())
  const [isLoading, setIsLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const itemsRef = useRef<Map<string, any>>(new Map())
  const esRef = useRef<EventSource | null>(null)

  useEffect(() => {
    if (esRef.current) {
      esRef.current.close()
      esRef.current = null
    }

    itemsRef.current = new Map()
    setItems(itemsRef.current)
    setDeletedKeys(new Set())
    setLoadError(null)
    onReset()

    if (!ctx) {
      setIsLoading(false)
      return
    }

    setIsLoading(true)

    const pendingRemovals = new Map<string, number>()
    let removalTimer: ReturnType<typeof setTimeout> | undefined
    // One timer for the earliest deadline; collect every due row in one update.
    function scheduleRemoval() {
      if (removalTimer !== undefined) clearTimeout(removalTimer)
      removalTimer = undefined
      let earliest = Infinity
      for (const deadline of pendingRemovals.values()) earliest = Math.min(earliest, deadline)
      if (earliest === Infinity) return
      removalTimer = setTimeout(() => {
        removalTimer = undefined
        const now = Date.now()
        const next = new Map(itemsRef.current)
        for (const [key, deadline] of pendingRemovals) {
          if (deadline <= now) {
            next.delete(key)
            pendingRemovals.delete(key)
          }
        }
        itemsRef.current = next
        setItems(next)
        setDeletedKeys(new Set(pendingRemovals.keys()))
        scheduleRemoval()
      }, Math.max(0, earliest - Date.now()))
    }

    function markDeleted(key: string) {
      // Repeated deletes/snapshots must not extend the original grace period.
      if (pendingRemovals.has(key)) return
      pendingRemovals.set(key, Date.now() + REMOVAL_DELAY_MS)
      onSelectedDeleted(key)
    }

    const url = `/sse/${encodeURIComponent(ctx)}/${encodeURIComponent(resource)}`
    const es = new EventSource(url)
    es.onmessage = (ev) => {
      try {
        const env: Envelope = JSON.parse(ev.data)
        if (env.type === 'SNAPSHOT' && Array.isArray(env.objects)) {
          const next = new Map(env.objects.map(object => [objectKey(object), object]))
          for (const key of next.keys()) pendingRemovals.delete(key)
          for (const [key, object] of itemsRef.current) {
            if (!next.has(key)) {
              next.set(key, object)
              markDeleted(key)
            }
          }
          itemsRef.current = next
          setItems(next)
          setDeletedKeys(new Set(pendingRemovals.keys()))
          scheduleRemoval()
          setIsLoading(false)
          setLoadError(null)
        } else if (env.type === 'ADDED' || env.type === 'MODIFIED') {
          setIsLoading(false)
          setLoadError(null)
          const uid = objectKey(env.object)
          const next = new Map(itemsRef.current)
          next.set(uid, env.object)
          if (pendingRemovals.delete(uid)) {
            setDeletedKeys(new Set(pendingRemovals.keys()))
            scheduleRemoval()
          }
          itemsRef.current = next
          setItems(next)
        } else if (env.type === 'DELETED') {
          setIsLoading(false)
          setLoadError(null)
          const uid = objectKey(env.object)
          if (itemsRef.current.has(uid)) {
            markDeleted(uid)
            setDeletedKeys(new Set(pendingRemovals.keys()))
            scheduleRemoval()
          }
        } else if (env.type === 'SYNCED') {
          setIsLoading(false)
          setLoadError(null)
        } else if (env.error) {
          setIsLoading(false)
          setLoadError(env.error)
          console.warn('sse error', env)
        }
      } catch (e) {
        console.warn('sse parse', e)
      }
    }
    es.onerror = (e) => {
      setLoadError('Connection interrupted; waiting for EventSource to reconnect')
      console.warn('sse error', e)
    }
    esRef.current = es
    return () => {
      if (removalTimer !== undefined) clearTimeout(removalTimer)
      pendingRemovals.clear()
      es.onmessage = null
      es.onerror = null
      es.close()
      esRef.current = null
    }
  }, [ctx, resource, onReset, onSelectedDeleted])

  return { items, deletedKeys, isLoading, loadError }
}
