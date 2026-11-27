import { NotFoundException, UnauthorizedException } from '@nestjs/common'
import type { ExecutionContext } from '@nestjs/common'
import type { ConfigService } from '@nestjs/config'

import { IntegrationKeyGuard } from './integration-key.guard'

const KEY = 'a'.repeat(64)

function guardWith(key: string | undefined): IntegrationKeyGuard {
	const config = { get: () => key } as unknown as ConfigService
	return new IntegrationKeyGuard(config)
}

function ctx(headers: Record<string, unknown>): ExecutionContext {
	return {
		switchToHttp: () => ({ getRequest: () => ({ headers }) })
	} as unknown as ExecutionContext
}

describe('IntegrationKeyGuard', () => {
	it('ключ у env не задано → маршрут вимкнено (404), навіть з будь-яким заголовком', () => {
		expect(() =>
			guardWith(undefined).canActivate(ctx({ 'x-integration-key': KEY }))
		).toThrow(NotFoundException)
	})

	it('без заголовка → 401', () => {
		expect(() => guardWith(KEY).canActivate(ctx({}))).toThrow(
			UnauthorizedException
		)
	})

	it('невірний ключ (у т.ч. інша довжина) → 401', () => {
		const g = guardWith(KEY)
		expect(() =>
			g.canActivate(ctx({ 'x-integration-key': 'b'.repeat(64) }))
		).toThrow(UnauthorizedException)
		expect(() => g.canActivate(ctx({ 'x-integration-key': 'a' }))).toThrow(
			UnauthorizedException
		)
	})

	it('масив значень заголовка не приймається', () => {
		expect(() =>
			guardWith(KEY).canActivate(ctx({ 'x-integration-key': [KEY] }))
		).toThrow(UnauthorizedException)
	})

	it('правильний ключ → доступ', () => {
		expect(
			guardWith(KEY).canActivate(ctx({ 'x-integration-key': KEY }))
		).toBe(true)
	})
})
