import { render } from "ink-testing-library"
// biome-ignore lint/correctness/noUnusedImports: Vitest transforms this test with the classic JSX runtime.
import React from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { ChatFooter } from "./ChatFooter"
import { DEFAULT_STATUS_LINE_PREFERENCES } from "../utils/statusline"
import type { TaskletActivitySummary } from "@shared/taskletObservation"
import stringWidth from "string-width"

const terminal = vi.hoisted(() => ({ columns: 120, rows: 40, resizeKey: 0 }))
vi.mock("../hooks/useTerminalSize", () => ({ useTerminalSize: () => terminal }))

const defaults = {
	autoApproveAll: false,
	cacheHitRate: 0,
	contextWindowSize: 100_000,
	gitBranch: "main",
	gitDiffStats: null,
	lastApiReqTotalTokens: 25_000,
	mode: "act" as const,
	modelId: "test-model",
	fastModeEnabled: false,
	provider: "test-provider",
	quietMode: false,
	totalCost: 0,
	workspacePath: "/workspace/project",
	yoloMode: false,
}

function renderFooter(props: Partial<React.ComponentProps<typeof ChatFooter>> = {}) {
	return render(<ChatFooter {...defaults} {...props} />).lastFrame() || ""
}

beforeEach(() => {
	terminal.columns = 120
})

describe("ChatFooter hierarchy", () => {
	it("keeps model/activity separate from resources, workspace and hints in at most four rows", () => {
		const frame = renderFooter({
			totalCost: 0.125,
			cacheHitRate: 0.8,
			preferences: { ...DEFAULT_STATUS_LINE_PREFERENCES, cost: true },
		})
		const rows = frame.split("\n")
		expect(rows).toHaveLength(4)
		expect(rows[0]).toContain("test-provider: test-model ·")
		expect(rows[0]).not.toContain("Context")
		expect(rows[1]).toContain("Context 25%")
		expect(rows[1]).toContain("$0.125")
		expect(rows[2]).toContain("project")
		expect(rows[3]).toContain("@ files")
		expect(frame).not.toContain("disabled")
		expect(frame).not.toContain("$0.000")
		expect(frame).not.toContain("cache")
	})

	it("hides unavailable and zero metrics rather than printing noise", () => {
		const frame = renderFooter({ lastApiReqTotalTokens: 0 })
		expect(frame).not.toContain("Context 0%")
		expect(frame).not.toContain("$0.000")
		expect(frame).not.toContain("Quiet")
	})

	it("keeps enabled permissions visible and explains quiet mode", () => {
		const frame = renderFooter({ autoApproveAll: true, yoloMode: true, quietMode: true })
		expect(frame).toContain("Auto-approve")
		expect(frame).toContain("YOLO")
		expect(frame).toContain("Quiet · approvals only")
	})

	it("shows fast mode next to the model", () => {
		expect(renderFooter({ fastModeEnabled: true })).toContain("test-provider: test-model fast ·")
	})

	it.each(["act", "plan"] as const)("preserves %s Goal controls in two rows", (mode) => {
		const frame = renderFooter({ isGoalActive: true, mode })
		expect(frame).toContain(mode === "plan" ? "Plan (Goal)" : "Act (Goal)")
		expect(frame).toContain("Ctrl+G details")
		expect(frame).toContain("Ctrl+↑/↓ previous prompts")
		expect(frame).toContain("@ files")
		expect(frame).not.toContain("Auto off")
		expect(frame.split("\n")).toHaveLength(2)
	})

	it("shows active agents on the identity row without mixing in usage", () => {
		const frame = renderFooter({ taskletActivity: { availability: "live", activeCount: 2 } as TaskletActivitySummary })
		expect(frame.split("\n")[0]).toContain("Agents · 2 active")
		expect(frame.split("\n")[0]).not.toContain("Context")
	})

	it("shows nonzero cost and the approval shortcut by default, keeping secondary fields off", () => {
		terminal.columns = 100
		const frame = renderFooter({ totalCost: 2, cacheHitRate: 0.8, gitDiffStats: { files: 2, additions: 5, deletions: 1 } })
		expect(frame).toContain("$2.000")
		expect(frame).toContain("Shift+Tab auto-approve")
		expect(frame).toContain("/quiet")
		expect(frame).not.toContain("Cache")
		expect(frame).not.toContain("2 files")
	})

	it("keeps effort next to the model and lets users hide it, cost and shortcuts", () => {
		const props = { reasoningEffort: "none" as const, totalCost: 0.0002, fastModeEnabled: true }
		expect(renderFooter(props)).toContain("test-model (none) fast")
		expect(renderFooter({ ...props, isGoalActive: true })).toContain("<$0.001")
		const preferences = { ...DEFAULT_STATUS_LINE_PREFERENCES, reasoningEffort: false, hints: false, cost: false }
		expect(renderFooter({ ...props, preferences })).not.toMatch(/none|Shift\+Tab|\$/)
	})

	it.each([false, true])("can restore detailed context, workspace and inactive indicators (Goal: %s)", (isGoalActive) => {
		const preferences = { ...DEFAULT_STATUS_LINE_PREFERENCES, contextBar: true, tokens: true, inactive: true, goalDetails: true }
		const frame = renderFooter({ preferences, isGoalActive })
		expect(frame).toContain(`${defaults.lastApiReqTotalTokens.toLocaleString()} tokens`)
		expect(frame).toContain("████████")
		expect(frame).toContain("project · main")
		expect(frame).toContain("Auto-approve off · YOLO off · Quiet off")
		if (isGoalActive) expect(frame).toContain("Ctrl+G details")
		expect(frame.split("\n")).toHaveLength(4)
	})

	it("prioritizes effort and nonzero cost over a long model name and optional metrics", () => {
		terminal.columns = 42
		const frame = renderFooter({
			modelId: "long-model-".repeat(10),
			reasoningEffort: "high",
			totalCost: 0.23,
			preferences: { ...DEFAULT_STATUS_LINE_PREFERENCES, tokens: true, contextBar: true },
		})
		expect(frame).toContain("… (high)")
		expect(frame).toContain("$0.230")
		for (const row of frame.split("\n")) expect(stringWidth(row)).toBeLessThanOrEqual(42)
	})

	it("supports optional metrics and suppresses unavailable weekly quotas", () => {
		const preferences = { ...DEFAULT_STATUS_LINE_PREFERENCES, cost: true, cache: true, diff: true, weeklyRemaining: true }
		const frame = renderFooter({
			preferences,
			totalCost: 0.25,
			cacheHitRate: 0.8,
			gitDiffStats: { files: 2, additions: 5, deletions: 1 },
		})
		expect(frame).toContain("$0.250")
		expect(frame).toContain("Cache 80%")
		expect(frame).toContain("2 files +5 -1")
		expect(frame).not.toContain("Weekly")
	})

	it("shows weekly remaining only for the Codex provider from its actual snapshot", () => {
		const props = {
			preferences: { ...DEFAULT_STATUS_LINE_PREFERENCES, weeklyRemaining: true },
			codexUsage: { rateLimits: [{ limitId: "codex", secondary: { usedPercent: 37, windowMinutes: 10080 } }] },
		}
		expect(renderFooter({ ...props, provider: "openai-codex" })).toContain("Weekly 63% left")
		expect(renderFooter(props)).not.toContain("Weekly")
	})

	it("keeps enabled permissions and Goal controls even when every optional field is hidden", () => {
		const preferences = Object.fromEntries(
			Object.keys(DEFAULT_STATUS_LINE_PREFERENCES).map((key) => [key, false]),
		) as typeof DEFAULT_STATUS_LINE_PREFERENCES
		const frame = renderFooter({ preferences, isGoalActive: true, autoApproveAll: true, yoloMode: true })
		expect(frame).toContain("Act (Goal)")
		expect(frame).toContain("Ctrl+G details")
		expect(frame).toContain("Auto-approve")
		expect(frame).toContain("YOLO")
		expect(frame).not.toContain("test-model")
		expect(frame).not.toContain("@ files")
	})

	it.each([30, 42, 60, 80, 120])("stays within four regular / two Goal rows at %i columns", (columns) => {
		terminal.columns = columns
		for (const isGoalActive of [false, true]) {
			const frame = renderFooter({
				isGoalActive,
				autoApproveAll: true,
				yoloMode: true,
				quietMode: true,
				modelId: "very-long-model-name-".repeat(8),
				workspacePath: `/workspace/${"長い名前".repeat(20)}`,
			})
			expect(frame).toContain("YOLO")
			expect(frame).toContain(columns < 48 ? "Auto" : "Auto-approve")
			expect(frame.split("\n").length).toBeLessThanOrEqual(isGoalActive ? 2 : 4)
			for (const row of frame.split("\n")) expect(stringWidth(row)).toBeLessThanOrEqual(columns)
		}
	})

	it("keeps task status anchored at the right edge and distinguishes the mode", () => {
		terminal.columns = 80
		const frame = renderFooter({ mode: "plan" })
		expect(frame.split("\n")[0]).toContain("● Plan")
		expect(frame.split("\n")[0]).toMatch(/Ready$/)
		expect(stringWidth(frame.split("\n")[0])).toBe(79)
	})

	it("avoids zero activity and misleading rounded-zero context", () => {
		const frame = renderFooter({
			lastApiReqTotalTokens: 20,
			taskletActivity: { availability: "live", activeCount: 0 } as TaskletActivitySummary,
		})
		expect(frame).not.toContain("0 active")
		expect(frame).toContain("Context <1%")
	})

	it("keeps the history and welcome anchors at 60 columns", () => {
		terminal.columns = 60
		const frame = renderFooter()
		expect(frame).toContain("Ctrl+↑/↓ history")
		expect(frame).toContain("@ files")
	})

	it("keeps Goal identity and controls at narrow widths", () => {
		terminal.columns = 42
		const frame = renderFooter({ isGoalActive: true })
		expect(frame).toContain("Act (Goal)")
		expect(frame).toContain("Ctrl+G")
		expect(frame.split("\n").length).toBeLessThanOrEqual(2)
	})
})
