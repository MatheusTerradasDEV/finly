import { useCallback, useEffect, useState } from 'react'
import { loadWorkspace } from '../services/finance'
import type { WorkspaceData } from '../types'

export function useFinance(userId: string) {
  const [data, setData] = useState<WorkspaceData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const reload = useCallback(async () => {
    if (!userId) { setData(null); setLoading(false); return }
    setLoading(true)
    setError('')
    try { setData(await loadWorkspace(userId)) }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Não foi possível carregar seus dados.') }
    finally { setLoading(false) }
  }, [userId])
  useEffect(() => { void reload() }, [reload])
  return { data, loading, error, reload }
}
