import { describe, expect, it } from "vitest"
import { DEFAULT_STATUS_LINE_PREFERENCES, getWeeklyRemainingPercent } from "./statusline"

describe("status line defaults", () => {
	it("enables high-value identity, context, workspace and hints without secondary metrics", () => {
		expect(DEFAULT_STATUS_LINE_PREFERENCES).toEqual({
			model: true,
			reasoningEffort: true,
			agents: true,
			context: true,
			workspace: true,
			branch: true,
			hints: true,
			weeklyRemaining: false,
			cache: false,
			cost: true,
			tokens: false,
			contextBar: false,
			inactive: false,
			goalDetails: false,
			diff: false,
		})
	})
})

describe("Codex weekly remaining", () => {
	it("does not fabricate quotas from missing or short-window data", () => {
		expect(getWeeklyRemainingPercent()).toBeUndefined()
		expect(getWeeklyRemainingPercent({ rateLimits: [{ limitId: "codex", secondary: { usedPercent: 25 } }] })).toBeUndefined()
		expect(
			getWeeklyRemainingPercent({ rateLimits: [{ limitId: "codex", primary: { usedPercent: 25, windowMinutes: 300 } }] }),
		).toBeUndefined()
	})

	it("does not mislabel a named additional limit as the main weekly quota", () => {
		expect(
			getWeeklyRemainingPercent({
				rateLimits: [{ limitId: "code-review", secondary: { usedPercent: 25, windowMinutes: 10080 } }],
			}),
		).toBeUndefined()
	})

	it.each([
		[37, 63],
		[0, 100],
		[100, 0],
		[120, 0],
		[-20, 100],
	])("converts %i used into %i remaining", (usedPercent, expected) => {
		expect(
			getWeeklyRemainingPercent({ rateLimits: [{ limitId: "codex", secondary: { usedPercent, windowMinutes: 10080 } }] }),
		).toBe(expected)
	})
})
