import { useCallback, useEffect, useRef, useState } from "react"
import { DEFAULT_STATUS_LINE_PREFERENCES, type StatusLinePreferences } from "../utils/statusline"
import { loadStatusLinePreferences, saveStatusLinePreferences, statusLinePreferencesPath } from "../utils/statusline-storage"

export function useStatusLinePreferences() {
	const [preferences, setPreferences] = useState<StatusLinePreferences>({ ...DEFAULT_STATUS_LINE_PREFERENCES })
	const [error, setError] = useState<string | null>(null)
	const savedRevision = useRef(0)
	const filePath = statusLinePreferencesPath()

	useEffect(() => {
		let cancelled = false
		const readRevision = savedRevision.current
		void loadStatusLinePreferences(filePath).then(
			(saved) => {
				if (cancelled || readRevision !== savedRevision.current) return
				setPreferences(saved)
				setError(null)
			},
			(reason: unknown) => {
				if (!cancelled && readRevision === savedRevision.current)
					setError(reason instanceof Error ? reason.message : String(reason))
			},
		)
		return () => {
			cancelled = true
		}
	}, [filePath])

	const savePreferences = useCallback(
		async (next: StatusLinePreferences) => {
			await saveStatusLinePreferences(next, filePath)
			savedRevision.current++
			setPreferences({ ...next })
			setError(null)
		},
		[filePath],
	)

	return { preferences, savePreferences, error }
}
