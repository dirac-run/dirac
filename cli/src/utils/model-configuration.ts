import type { ApiConfiguration, ModelProviderSelection } from "@shared/api"
import { inferenceSpeedResetForSelection } from "@shared/modelProviderSelection"
import { isSettingsKey, type Settings } from "@shared/storage/state-keys"
import type { Mode } from "@shared/storage/types"
import { applyApiConfigurationTransaction, type ApiConfigurationTransactionContext } from "@/core/controller/models/apiConfigurationTransaction"
import { StateManager } from "@/core/storage/StateManager"

type ModeSelections = Partial<Record<Mode, Pick<ModelProviderSelection, "provider" | "modelId">>>

/** Validate the live selection and persist the defaults without copying session-only speed choices to disk. */
export async function applyCliModelConfiguration(
	context: ApiConfigurationTransactionContext | undefined,
	selectionPatch: Partial<ApiConfiguration>,
	selections: ModeSelections,
	persist: (patch: Partial<ApiConfiguration>) => Promise<void>,
): Promise<void> {
	const stateManager = context?.stateManager ?? StateManager.get()
	const task = context?.task
	const sessionConfiguration = stateManager.getApiConfiguration()
	const taskConfiguration = task?.getWorkingConfiguration().apiConfiguration ?? sessionConfiguration
	const persistedPatch = { ...selectionPatch }
	const taskPatch = { ...selectionPatch }
	const sessionPatch = { ...selectionPatch }

	for (const mode of ["plan", "act"] as const) {
		const selection = selections[mode]
		if (!selection) continue
		const key = mode === "plan" ? "planModeInferenceSpeed" : "actModeInferenceSpeed"
		const persistedReset = inferenceSpeedResetForSelection(selection, stateManager.getSystemDefaultSettingsKey(key))
		const taskReset = inferenceSpeedResetForSelection(selection, taskConfiguration[key])
		const sessionReset = inferenceSpeedResetForSelection(selection, sessionConfiguration[key])
		if (persistedReset) persistedPatch[key] = persistedReset
		if (taskReset) taskPatch[key] = taskReset
		if (sessionReset) sessionPatch[key] = sessionReset
	}

	const commit = async () => {
		await persist(persistedPatch)
		// Only replace existing overrides addressed by this save. A CLI flag is an initial
		// choice, not a lock; unrelated CLI flags and the other mode still take precedence.
		for (const [key, value] of Object.entries(sessionPatch)) {
			if (isSettingsKey(key) && stateManager.hasSessionOverride(key)) {
				stateManager.setSessionOverride(key, value as Settings[typeof key])
			}
		}
	}
	if (!context) {
		await commit()
		return
	}
	await applyApiConfigurationTransaction(context, { ...sessionConfiguration, ...sessionPatch }, commit, undefined, taskPatch)
}
