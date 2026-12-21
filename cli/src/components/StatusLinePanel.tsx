import { Box, Text, useInput } from "ink"
import React, { useState } from "react"
import { theme } from "../constants/theme"
import { useStdinContext } from "../context/StdinContext"
import { shouldIgnoreTerminalInput } from "../utils/input"
import { useTerminalSize } from "../hooks/useTerminalSize"
import { DEFAULT_STATUS_LINE_PREFERENCES, STATUS_LINE_FIELDS, type StatusLinePreferences } from "../utils/statusline"

export interface StatusLinePanelProps {
	preferences: StatusLinePreferences
	onSave: (preferences: StatusLinePreferences) => Promise<void> | void
	onClose: () => void
	isActive?: boolean
}

/** Draft changes are local until Enter; cancelling never writes preferences. */
export const StatusLinePanel: React.FC<StatusLinePanelProps> = ({ preferences, onSave, onClose, isActive = true }) => {
	const { isRawModeSupported } = useStdinContext()
	const [draft, setDraft] = useState(() => ({ ...preferences }))
	const [selected, setSelected] = useState(0)
	const [saving, setSaving] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const { rows, columns } = useTerminalSize()
	const itemCount = STATUS_LINE_FIELDS.length + 1
	const visibleCount = Math.max(1, Math.min(itemCount, rows - 10))
	const viewportStart = Math.min(Math.max(0, selected - visibleCount + 1), itemCount - visibleCount)

	const save = async () => {
		setSaving(true)
		setError(null)
		try {
			await onSave(draft)
			onClose()
		} catch (reason) {
			setError(reason instanceof Error ? reason.message : String(reason))
			setSaving(false)
		}
	}

	useInput(
		(input, key) => {
			if (shouldIgnoreTerminalInput(input, key)) return
			if (key.escape) {
				if (!saving) onClose()
				return
			}
			if (saving) return
			if (key.upArrow) setSelected((index) => Math.max(0, index - 1))
			else if (key.downArrow) setSelected((index) => Math.min(itemCount - 1, index + 1))
			else if (input === " ") {
				const field = STATUS_LINE_FIELDS[selected]
				setDraft((current) =>
					field ? { ...current, [field.key]: !current[field.key] } : { ...DEFAULT_STATUS_LINE_PREFERENCES },
				)
			} else if (key.return) void save()
		},
		{ isActive: isRawModeSupported && isActive },
	)

	return (
		<Box flexDirection="column">
			<Text color={theme.muted} wrap="truncate-end">
				Choose footer fields. Enabled permissions and Goal controls always stay visible.
			</Text>
			{Array.from({ length: visibleCount }, (_, offset) => {
				const index = viewportStart + offset
				const field = STATUS_LINE_FIELDS[index]
				const active = index === selected
				return (
					<Text key={field?.key ?? "reset"} color={active ? theme.text : theme.muted} bold={active} wrap="truncate-end">
						{active ? "› " : "  "}
						{field ? `[${draft[field.key] ? "x" : " "}] ${field.label}` : "Reset to defaults"}
						{field && columns >= 80 ? ` · ${field.description}` : ""}
					</Text>
				)
			})}
			{visibleCount < itemCount && (
				<Text color={theme.muted}>
					{selected + 1}/{itemCount}
				</Text>
			)}
			{error && (
				<Text color={theme.error} wrap="truncate-end">
					Could not save: {error}
				</Text>
			)}
			<Text color={theme.muted} wrap="truncate-end">
				{saving ? "Saving…" : "↑/↓ choose · Space toggle/reset · Enter save · Esc cancel"}
			</Text>
		</Box>
	)
}
