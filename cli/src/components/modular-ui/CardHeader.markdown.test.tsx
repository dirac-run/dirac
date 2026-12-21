import { CardStatus } from "@shared/ExtensionMessage"
import { Box } from "ink"
import { render } from "ink-testing-library"
// biome-ignore lint/correctness/noUnusedImports: Classic JSX runtime requires React in scope.
import React from "react"
import stringWidth from "string-width"
import { afterEach, describe, expect, it } from "vitest"
import { ansiForeground, configureTerminalTheme, TerminalColorMode, theme } from "../../constants/theme"
import { getIcon, getStatusIcon, setIconMode } from "../../utils/icon-mapping"
import { CardHeader } from "./CardHeader"

const plain = (frame: string) => frame.replace(/\u001B\[[0-9;]*m/g, "")

afterEach(() => {
	configureTerminalTheme(TerminalColorMode.DARK, {})
	setIconMode(null)
})

describe("calm terminal status and identity markers", () => {
	it.each([TerminalColorMode.DARK, TerminalColorMode.LIGHT])("separates role and status colors in %s mode", (mode) => {
		configureTerminalTheme(mode, {})
		expect(theme.status.success).not.toBe(theme.userMessage)
		const success = theme.status.success
			.slice(1)
			.match(/.{2}/g)!
			.map((value) => Number.parseInt(value, 16))
		expect(success[2]).toBeGreaterThan(success[0])
		expect(success[2]).toBeGreaterThan(success[1])
	})

	it.each([CardStatus.SUCCESS, CardStatus.ERROR])("uses one status glyph without generic %s text on tools", (status) => {
		const view = render(<CardHeader header="Read source" status={status} icon="file-text" />)
		const frame = view.lastFrame() ?? ""
		const marker = status === CardStatus.SUCCESS ? "☑" : "×"
		expect(plain(frame)).toContain(`Read source ${marker}`)
		expect(plain(frame)).not.toMatch(/success|error/i)
		expect(plain(frame).split(marker)).toHaveLength(2)
		expect(frame).toContain(`${ansiForeground(theme.toolHeader)}Read source`)
		expect(frame).toContain(
			`${ansiForeground(status === CardStatus.SUCCESS ? theme.status.success : theme.status.error)}${marker}`,
		)
		view.unmount()
	})

	it.each([CardStatus.SUCCESS, CardStatus.ERROR])("uses a distinct agent marker, neutral title and one %s status", (status) => {
		const view = render(<CardHeader header="Curie → Planck · Message" communication={{ actor: "Curie" }} status={status} />)
		const frame = view.lastFrame() ?? ""
		expect(plain(frame)).toContain(status === CardStatus.SUCCESS ? "☑" : "×")
		expect(plain(frame)).not.toMatch(/\[success\]|\[error\]/i)
		expect(plain(frame)).not.toContain("❯")
		expect(plain(frame)).toContain("↔")
		expect(frame).toContain(`${ansiForeground(theme.agentMessage)}Curie`)
		expect(frame).not.toContain(`${ansiForeground(theme.error)}Curie`)
		expect(frame).not.toContain(`${ansiForeground(theme.userMessage)}Curie`)
		view.unmount()
	})

	it("preserves meaningful custom statuses and receipt outcomes", () => {
		for (const props of [
			{ status: CardStatus.WAITING_FOR_INPUT, statusLabel: "Waiting for input" },
			{ status: CardStatus.SUCCESS, statusLabel: "3 files updated" },
		]) {
			for (const compact of [false, true]) {
				const view = render(<CardHeader header="Edit source" compact={compact} {...props} />)
				expect(plain(view.lastFrame() ?? "")).toContain(props.statusLabel)
				view.unmount()
			}
		}
		const view = render(
			<CardHeader
				header="Inspect"
				status={CardStatus.SUCCESS}
				receipt={{ operation: "inspect", outcome: "retrieved", rows: [] }}
			/>,
		)
		expect(plain(view.lastFrame() ?? "")).toContain("[Retrieved]")
		view.unmount()
	})

	it.each([CardStatus.SUCCESS, CardStatus.ERROR])("preserves the %s glyph on a narrow communication row", (status) => {
		const view = render(
			<Box width={16}>
				<CardHeader
					header="Curie → Planck · Very long message"
					communication={{ actor: "Curie" }}
					status={status}
					renderWidth={16}
				/>
			</Box>,
		)
		const frame = plain(view.lastFrame() ?? "")
		expect(frame).toContain(status === CardStatus.SUCCESS ? "☑" : "×")
		expect(frame.split("\n")).toHaveLength(1)
		expect(stringWidth(frame)).toBeLessThanOrEqual(16)
		view.unmount()
	})

	it("never adds an emoji selector to success and keeps agent icons distinct from the user prompt", () => {
		expect(getStatusIcon(CardStatus.SUCCESS)).toBe("☑")
		expect(getStatusIcon(CardStatus.ERROR)).toBe("×")
		expect(getStatusIcon(CardStatus.SUCCESS)).not.toMatch(/[\uFE0E\uFE0F]/)
		for (const mode of ["emoji", "unicode"] as const) {
			expect(getIcon("check-circle-2", mode)).toBe("☑")
			expect(getIcon("x-circle", mode)).toBe("×")
		}
		for (const mode of ["emoji", "unicode", "ascii"] as const) {
			setIconMode(mode)
			expect(getIcon("message-square")).not.toBe("❯")
		}
	})
})
