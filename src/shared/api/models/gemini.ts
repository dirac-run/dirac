import type { ModelInfo } from "./types"
import { MODEL_CAPABILITIES } from "./capabilities"

export type GeminiModelId = keyof typeof geminiModels

export const geminiDefaultModelId: GeminiModelId = "gemini-4-neon"

// Gemini API and Vertex global standard rates match for these models.
export const gemini4Models = {
	"gemini-4-neon": {
		...MODEL_CAPABILITIES["gemini-4-neon"],
		supportsPromptCache: true,
		supportsGlobalEndpoint: true,
		inputPrice: 3,
		outputPrice: 15,
		cacheReadsPrice: 0.15,
		cacheWritesPrice: 0,
		description: "Google's Gemini 4 model for fast, complex software engineering and multimodal reasoning.",
	},
	"gemini-4-carbon": {
		...MODEL_CAPABILITIES["gemini-4-carbon"],
		supportsPromptCache: true,
		supportsGlobalEndpoint: true,
		inputPrice: 4,
		outputPrice: 20,
		cacheReadsPrice: 0.2,
		cacheWritesPrice: 0,
		description: "Google's Gemini 4 flagship for deep reasoning and long-horizon software engineering.",
	},
	"gemini-4-hydrogen": {
		...MODEL_CAPABILITIES["gemini-4-hydrogen"],
		supportsPromptCache: true,
		supportsGlobalEndpoint: true,
		inputPrice: 1.5,
		outputPrice: 7.5,
		cacheReadsPrice: 0.075,
		cacheWritesPrice: 0,
		description: "Google's fast, cost-efficient Gemini 4 model for everyday coding and tool use.",
	},
} as const satisfies Record<string, ModelInfo>

export const geminiModels = {
	...gemini4Models,
	"gemini-3.1-pro-preview": {
		...MODEL_CAPABILITIES["gemini-3.1-pro-preview"],
		supportsPromptCache: true,
		inputPrice: 4.0,
		outputPrice: 18.0,
		cacheReadsPrice: 0.4,
		thinkingConfig: {
			// If you don't specify a thinking level, Gemini will use the model's default
			// dynamic thinking level, "high", for Gemini 3 Pro Preview.
			geminiThinkingLevel: "high" as const,
			supportsThinkingLevel: true,
		},
		tiers: [
			{
				contextWindow: 200000,
				inputPrice: 2.0,
				outputPrice: 12.0,
				cacheReadsPrice: 0.2,
			},
			{
				contextWindow: Number.POSITIVE_INFINITY,
				inputPrice: 4.0,
				outputPrice: 18.0,
				cacheReadsPrice: 0.4,
			},
		],
	},
	"gemini-3-pro-preview": {
		...MODEL_CAPABILITIES["gemini-3-pro-preview"],
		supportsPromptCache: true,
		inputPrice: 4.0,
		outputPrice: 18.0,
		cacheReadsPrice: 0.4,
		thinkingConfig: {
			geminiThinkingLevel: "high" as const,
			supportsThinkingLevel: true,
		},
		tiers: [
			{
				contextWindow: 200000,
				inputPrice: 2.0,
				outputPrice: 12.0,
				cacheReadsPrice: 0.2,
			},
			{
				contextWindow: Number.POSITIVE_INFINITY,
				inputPrice: 4.0,
				outputPrice: 18.0,
				cacheReadsPrice: 0.4,
			},
		],
	},
	"gemini-3-flash-preview": {
		...MODEL_CAPABILITIES["gemini-3-flash-preview"],
		supportsPromptCache: true,
		supportsGlobalEndpoint: true,
		inputPrice: 0.5,
		outputPrice: 3.0,
		cacheReadsPrice: 0.05,
		cacheWritesPrice: 0.0,
		temperature: 0.35,
		thinkingConfig: {
			geminiThinkingLevel: "low" as const,
			supportsThinkingLevel: true,
		},
	},
	"gemini-3.5-flash": {
		...MODEL_CAPABILITIES["gemini-3.5-flash"],
		supportsPromptCache: true,
		supportsGlobalEndpoint: true,
		inputPrice: 1.5,
		outputPrice: 9.0,
		cacheReadsPrice: 0.15,
		cacheWritesPrice: 0.0,
		temperature: 1.0,
		thinkingConfig: {
			geminiThinkingLevel: "high" as const,
			supportsThinkingLevel: true,
		},
	},
	"gemini-3.5-flash-lite": {
		...MODEL_CAPABILITIES["gemini-3.5-flash-lite"],
		supportsPromptCache: true,
		supportsGlobalEndpoint: true,
		inputPrice: 0.3,
		outputPrice: 2.5,
		cacheReadsPrice: 0.03,
		cacheWritesPrice: 0.0,
		temperature: 1.0,
		thinkingConfig: {
			geminiThinkingLevel: "high" as const,
			supportsThinkingLevel: true,
		},
	},
	"gemini-3.6-flash": {
		...MODEL_CAPABILITIES["gemini-3.6-flash"],
		supportsPromptCache: true,
		supportsGlobalEndpoint: true,
		inputPrice: 0.75,
		outputPrice: 3.75,
		cacheReadsPrice: 0.075,
		cacheWritesPrice: 0.0,
		temperature: 1.0,
		thinkingConfig: {
			geminiThinkingLevel: "high" as const,
			supportsThinkingLevel: true,
		},
	},
	"gemini-3.7-flash": {
		...MODEL_CAPABILITIES["gemini-3.7-flash"],
		supportsPromptCache: true,
		supportsGlobalEndpoint: true,
		inputPrice: 0.75,
		outputPrice: 3.75,
		cacheReadsPrice: 0.075,
		cacheWritesPrice: 0.0,
		temperature: 1.0,
		description:
			"Google's most capable Flash model for agentic workflows and multimodal reasoning. Introductory pricing applies through December 31, 2026.",
		thinkingConfig: {
			geminiThinkingLevel: "medium" as const,
			supportsThinkingLevel: true,
		},
	},
	"gemini-3.8-flash": {
		...MODEL_CAPABILITIES["gemini-3.8-flash"],
		supportsPromptCache: true,
		supportsGlobalEndpoint: true,
		inputPrice: 0.75,
		outputPrice: 3.75,
		cacheReadsPrice: 0.075,
		cacheWritesPrice: 0.0,
		temperature: 1.0,
		description:
			"Google's Gemini 3.8 Flash model for agentic workflows and multimodal reasoning. Introductory pricing applies through December 31, 2026.",
		thinkingConfig: {
			geminiThinkingLevel: "high" as const,
			supportsThinkingLevel: true,
		},
	},
	"gemini-2.5-pro": {
		...MODEL_CAPABILITIES["gemini-2.5-pro"],
		supportsPromptCache: true,
		inputPrice: 2.5,
		outputPrice: 15,
		cacheReadsPrice: 0.625,
		thinkingConfig: {
			maxBudget: 32767,
		},
		tiers: [
			{
				contextWindow: 200000,
				inputPrice: 1.25,
				outputPrice: 10,
				cacheReadsPrice: 0.31,
			},
			{
				contextWindow: Number.POSITIVE_INFINITY,
				inputPrice: 2.5,
				outputPrice: 15,
				cacheReadsPrice: 0.625,
			},
		],
	},
	"gemini-2.5-flash-lite-preview-06-17": {
		...MODEL_CAPABILITIES["gemini-2.5-flash-lite-preview-06-17"],
		supportsPromptCache: true,
		supportsGlobalEndpoint: true,
		inputPrice: 0.1,
		outputPrice: 0.4,
		cacheReadsPrice: 0.025,
		description: "Preview version - may not be available in all regions",
		thinkingConfig: {
			maxBudget: 24576,
		},
	},
	"gemini-2.5-flash": {
		...MODEL_CAPABILITIES["gemini-2.5-flash"],
		supportsPromptCache: true,
		inputPrice: 0.3,
		outputPrice: 2.5,
		cacheReadsPrice: 0.075,
		thinkingConfig: {
			maxBudget: 24576,
			outputPrice: 3.5,
		},
	},
} as const satisfies Record<string, ModelInfo>
