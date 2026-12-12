import React, { useState } from "react"
import { Box, Text, useInput } from "ink"
import type { ApiProvider, ModelInfo, ModelProviderSelection, OpenAiCompatibleProfile } from "@shared/api"
import { ANTHROPIC_MAX_THINKING_BUDGET, ANTHROPIC_MIN_THINKING_BUDGET, getModelInfoForProvider } from "@shared/api"
import { getReasoningEffortOptionsForModel } from "@shared/utils/reasoning-support"
import { getProviderMembershipState } from "@/core/storage/providerMembership"
import { StateManager } from "@/core/storage/StateManager"
import type { Controller } from "@/core/controller"
import { getProviderLabel, getValidCliProviders } from "../../utils/providers"
import { ModelPicker, CUSTOM_MODEL_ID } from "../ModelPicker"
import { BedrockCustomFlowPage } from "./subpages/SetupPages"
import { SearchableList } from "../SearchableList"
import { theme } from "../../constants/theme"
import { shouldIgnoreTerminalInput } from "../../utils/input"
const EMPTY_HEADERS: Record<string, string> = {}

interface Props {
	value?: ModelProviderSelection
	controller?: Controller
	onSave: (selection: ModelProviderSelection) => Promise<void>
	onCancel: () => void
}
interface ProviderChoice { id: string; label: string; provider: ApiProvider; openAiProfileName?: string }
export function configuredModelChoices(providers: ApiProvider[], profiles: OpenAiCompatibleProfile[], legacyBaseUrl?: string, hasLegacyApiKey = false): ProviderChoice[] {
	return providers.flatMap<ProviderChoice>((provider) => provider === "openai" && profiles.length
		? [
			...(legacyBaseUrl || hasLegacyApiKey ? [{ id: provider, label: `Saved endpoint · ${legacyBaseUrl || "Default URL"}`, provider }] : []),
			...profiles.map((profile) => ({ id: `endpoint:${profile.name}`, label: profile.name, provider, openAiProfileName: profile.name })),
		]
		: [{ id: provider, label: getProviderLabel(provider), provider }])
}

/** Changing a model drops the previous model's reasoning settings, not its endpoint identity. */
export function selectionForModel(previous: ModelProviderSelection, modelId: string, modelInfo?: ModelInfo): ModelProviderSelection {
	return {
		provider: previous.provider, openAiProfileName: previous.openAiProfileName, modelId,
		modelInfo: modelInfo ?? getModelInfoForProvider(previous.provider, modelId),
		...(previous.provider === "vscode-lm" ? { vsCodeLmModelSelector: previous.vsCodeLmModelSelector } : {}),
	}
}

function selectionModelInfo(selection: ModelProviderSelection) {
	return {
		...getModelInfoForProvider(selection.provider, selection.awsBedrockCustomModelBaseId ?? selection.modelId),
		...selection.modelInfo,
	}
}

/** Controlled input: callers own persistence and main-task versus independent binding. */
export const ModelSelectionEditor: React.FC<Props> = ({ value, controller, onSave, onCancel }) => {
	const state = StateManager.get()
	const profiles = state.getSystemDefaultSettingsKey("openAiCompatibleProfiles")
	const legacyBaseUrl = state.getSystemDefaultSettingsKey("openAiBaseUrl")
	const choices = configuredModelChoices(getProviderMembershipState(state).configuredApiProviders.filter((provider) => getValidCliProviders().includes(provider)), profiles, legacyBaseUrl, !!(state.getSecretKey("openAiCompatibleCustomApiKey") || state.getSecretKey("openAiApiKey")))
	const [selection, setSelection] = useState<ModelProviderSelection | undefined>(value)
	const [step, setStep] = useState<"provider" | "model" | "custom" | "options" | "effort" | "budget" | "bedrock">(
		value?.modelId ? "options" : value ? "model" : "provider",
	)
	const [text, setText] = useState("")
	const [error, setError] = useState("")
	const [busy, setBusy] = useState(false)
	const profile = profiles.find((candidate) => candidate.name === selection?.openAiProfileName)
	const info = selection ? selectionModelInfo(selection) : undefined
	const efforts = info ? getReasoningEffortOptionsForModel(selection?.modelId, info) : []
	const showBudget = !!(info?.thinkingConfig || info?.supportsReasoning) && !info?.thinkingAlwaysOn && !efforts.length && !info?.thinkingConfig?.supportsThinkingLevel
	const showThinkingToggle = info?.supportsAdaptiveThinking && info.supportsReasoningEffort && !info.thinkingAlwaysOn
	const requiresThinking = selection?.reasoningEffort === "xhigh" || selection?.reasoningEffort === "max"
	const maxBudget = info?.thinkingConfig?.maxBudget ?? ANTHROPIC_MAX_THINKING_BUDGET
	const applySelection = async (next: ModelProviderSelection) => {
		setBusy(true)
		setError("")
		try {
			await onSave(next)
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : String(failure))
		} finally {
			setBusy(false)
		}
	}
	const selectModel = (next: ModelProviderSelection) => {
		if (!getReasoningEffortOptionsForModel(next.modelId, selectionModelInfo(next)).length) {
			void applySelection(next)
			return
		}
		setSelection(next)
		setError("")
		setStep("effort")
	}
	useInput((input, key) => {
		if (busy || step === "bedrock" || shouldIgnoreTerminalInput(input, key)) return
		if (key.escape) { onCancel(); return }
		if (!selection || (step !== "custom" && step !== "budget")) return
		if (key.return) {
			const entered = text.trim()
			if (!entered) return
			if (step === "custom") {
				if (entered !== CUSTOM_MODEL_ID) selectModel(selectionForModel(selection, entered))
				return
			}
			const budget = Number(entered)
			if (!Number.isSafeInteger(budget) || (budget !== 0 && (budget < ANTHROPIC_MIN_THINKING_BUDGET || budget > maxBudget))) {
				setError(`Use 0 or ${ANTHROPIC_MIN_THINKING_BUDGET}–${maxBudget} tokens`)
				return
			}
			void applySelection({ ...selection, thinkingBudgetTokens: budget })
		} else if (key.backspace || key.delete) setText((current) => current.slice(0, -1))
		else if (input && !key.ctrl && !key.meta) setText((current) => current + input)
	})
	return <Box flexDirection="column">
		{error && <Text color={theme.error}>{error}</Text>}
		{busy && <Text>Saving…</Text>}
		{step === "bedrock" && selection && <BedrockCustomFlowPage isActive={!busy} onCancel={() => setStep("model")} onComplete={(arn, baseModelId) => {
			selectModel({
				...selectionForModel(selection, arn, getModelInfoForProvider("bedrock", baseModelId)),
				awsBedrockCustomSelected: true,
				awsBedrockCustomModelBaseId: baseModelId,
			})
		}} />}
		{step === "provider" && <SearchableList isActive={!busy} items={choices} onSelect={(item) => {
			const choice = choices.find((candidate) => candidate.id === item.id)!
			setSelection({ provider: choice.provider, modelId: "", openAiProfileName: choice.openAiProfileName }); setStep("model")
		}} />}
		{step === "model" && selection && <ModelPicker provider={selection.provider} controller={controller}
			// Unnamed endpoints use the backend's coherent effective setup, including credential overrides.
			// Named endpoints supply every field explicitly so keyless profiles never inherit legacy auth.
			baseUrl={profile?.baseUrl}
			apiKey={profile ? profile.apiKey ?? "" : undefined}
			headers={profile ? profile.headers ?? EMPTY_HEADERS : undefined}
			isActive={!busy} onChange={() => { }} onSubmit={() => { }} onSelectModel={(id, metadata) => {
				if (id === CUSTOM_MODEL_ID) { setText(""); setStep(selection.provider === "bedrock" ? "bedrock" : "custom"); return }
				selectModel(selectionForModel(selection, id, metadata))
			}} />}
		{(step === "custom" || step === "budget") && <Text>{step === "budget" ? "Thinking budget (0 = off)" : "Custom model ID"}: {text}▏</Text>}
		{(step === "options" || step === "effort") && selection && <Box flexDirection="column">
			<Text>{selection.openAiProfileName ?? getProviderLabel(selection.provider)} · {selection.modelId}</Text>
			{step === "effort" && <Text bold>Select reasoning effort</Text>}
			<SearchableList key={step} isActive={!busy} items={[
				...(step === "options" ? [{ id: "provider", label: "Provider / endpoint" }, { id: "model", label: "Model" }] : []),
				...efforts.map((effort) => ({ id: `effort:${effort}`, label: `Reasoning: ${effort}${selection.reasoningEffort === effort ? " ✓" : ""}` })),
				...(step === "options" && showThinkingToggle ? [{ id: "thinking", label: `${info?.supportsBetweenToolsThinking ? "Up-front thinking" : "Thinking"}: ${requiresThinking || selection.thinkingBudgetTokens !== 0 ? "on" : "off"}${requiresThinking ? " (required at this effort)" : ""}` }] : []),
				...(step === "options" && showBudget ? [{ id: "budget", label: `Thinking budget: ${selection.thinkingBudgetTokens ?? "default"}` }] : []),
			]} onSelect={(item) => {
				const effort = efforts.find((effort) => item.id === `effort:${effort}`)
				if (effort) { void applySelection({ ...selection, reasoningEffort: effort }); return }
				if (item.id === "thinking") {
					if (!requiresThinking) void applySelection({ ...selection, thinkingBudgetTokens: selection.thinkingBudgetTokens === 0 ? ANTHROPIC_MIN_THINKING_BUDGET : 0 })
					return
				}
				if (item.id === "budget") setText(String(selection.thinkingBudgetTokens ?? 0))
				if (item.id === "provider" || item.id === "model" || item.id === "budget") setStep(item.id)
			}} />
		</Box>}
		{step !== "bedrock" && <Text color={theme.muted}>{step === "custom" || step === "budget" ? "Enter apply · Esc cancel" : "Type to search · Enter select · Esc cancel"}</Text>}
	</Box>
}
