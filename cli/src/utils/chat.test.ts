import { describe, expect, it } from "vitest"
import { getActionShortcutNumber } from "./chat"

describe("getActionShortcutNumber", () => {
	it.each([
		["1", {}, 1],
		["9", {}, 9],
		["0", {}, undefined],
		["2 kittens", {}, undefined],
		["12", {}, undefined],
		["2", { ctrl: true }, undefined],
		["2", { meta: true }, undefined],
	])("maps %j with %j to %s", (input, key, expected) => {
		expect(getActionShortcutNumber(input, key)).toBe(expected)
	})
})
