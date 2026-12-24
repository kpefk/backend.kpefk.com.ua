import {
	ExecutionContext,
	ForbiddenException,
	UnauthorizedException
} from '@nestjs/common'
import type { Reflector } from '@nestjs/core'
import { ApiTokenKind, UserRole } from '@prisma/client'

import type { UserService } from '@/user/user.service'

import type { ApiKeyAccessRule } from '../decorators/api-key-access.decorator'
import { IS_PUBLIC_KEY } from '../decorators/public.decorator'

import { AuthGuard } from './auth.guard'

interface FakeRequest {
	method: string
	headers: { authorization?: string }
	session: {
		userId?: string
		destroy: jest.Mock
	}
	user?: unknown
}

function makeRequest(opts: {
	userId?: string
	user?: unknown
	destroyError?: Error
	authorization?: string
	method?: string
}): FakeRequest {
	return {
		method: opts.method ?? 'GET',
		headers: { authorization: opts.authorization },
		session: {
			userId: opts.userId,
			destroy: jest.fn((callback: (error?: Error) => void) =>
				callback(opts.destroyError)
			)
		},
		user: opts.user
	}
}

function makeGuard(opts: {
	isPublic?: boolean
	user?: { id: string; isActive: boolean } | null
	tokenUser?: { id: string; isActive: boolean; role?: UserRole } | null
	kind?: ApiTokenKind
	scopes?: string[]
	keyAccess?: ApiKeyAccessRule
}) {
	const findById = jest.fn(() =>
		opts.user
			? Promise.resolve(opts.user)
			: Promise.reject(new Error('not found'))
	)
	const findByApiToken = jest.fn(() =>
		Promise.resolve(
			opts.tokenUser
				? {
						user: opts.tokenUser,
						kind: opts.kind ?? ApiTokenKind.APP,
						scopes: opts.scopes ?? []
					}
				: null
		)
	)
	const userService = { findById, findByApiToken } as unknown as UserService
	const reflector = {
		getAllAndOverride: jest.fn((key: string) =>
			key === IS_PUBLIC_KEY ? (opts.isPublic ?? false) : opts.keyAccess
		)
	} as unknown as Reflector
	return {
		guard: new AuthGuard(userService, reflector),
		findById,
		findByApiToken
	}
}

function makeContext(request: FakeRequest): ExecutionContext {
	return {
		getHandler: () => undefined,
		getClass: () => undefined,
		switchToHttp: () => ({ getRequest: () => request })
	} as unknown as ExecutionContext
}

describe('AuthGuard', () => {
	it('пропускає @Public() без звернення до БД', async () => {
		const { guard, findById } = makeGuard({ isPublic: true })
		const request = makeRequest({})

		await expect(guard.canActivate(makeContext(request))).resolves.toBe(
			true
		)
		expect(findById).not.toHaveBeenCalled()
	})

	it('без userId у сесії — 401', async () => {
		const { guard } = makeGuard({})

		await expect(
			guard.canActivate(makeContext(makeRequest({})))
		).rejects.toBeInstanceOf(UnauthorizedException)
	})

	it('активний користувач проходить і потрапляє в request.user', async () => {
		const user = { id: 'u1', isActive: true }
		const { guard } = makeGuard({ user })
		const request = makeRequest({ userId: 'u1' })

		await expect(guard.canActivate(makeContext(request))).resolves.toBe(
			true
		)
		expect(request.user).toBe(user)
		expect(request.session.destroy).not.toHaveBeenCalled()
	})

	it('деактивований користувач — 401 і сесію знищено', async () => {
		const { guard } = makeGuard({ user: { id: 'u2', isActive: false } })
		const request = makeRequest({ userId: 'u2' })

		await expect(guard.canActivate(makeContext(request))).rejects.toThrow(
			'Ваш акаунт деактивовано. Зверніться до адміністратора.'
		)
		expect(request.session.destroy).toHaveBeenCalledTimes(1)
		expect(request.user).toBeUndefined()
	})

	it('помилка знищення сесії не відкриває доступ', async () => {
		const { guard } = makeGuard({ user: { id: 'u3', isActive: false } })
		const request = makeRequest({
			userId: 'u3',
			destroyError: new Error('redis down')
		})

		await expect(
			guard.canActivate(makeContext(request))
		).rejects.toBeInstanceOf(UnauthorizedException)
	})

	it('повторний прохід (request.user уже є) не ходить у БД', async () => {
		const { guard, findById } = makeGuard({})
		const request = makeRequest({ userId: 'u1', user: { id: 'u1' } })

		await expect(guard.canActivate(makeContext(request))).resolves.toBe(
			true
		)
		expect(findById).not.toHaveBeenCalled()
	})

	describe('токен застосунку (Authorization: Bearer)', () => {
		it('чинний токен без сесії — проходить, користувач у request.user', async () => {
			const user = { id: 'u4', isActive: true }
			const { guard, findByApiToken } = makeGuard({ tokenUser: user })
			const request = makeRequest({ authorization: 'Bearer mkp_abc' })

			await expect(guard.canActivate(makeContext(request))).resolves.toBe(
				true
			)
			expect(findByApiToken).toHaveBeenCalledWith('mkp_abc')
			expect(request.user).toBe(user)
		})

		it('невідомий / відкликаний токен — 401', async () => {
			const { guard } = makeGuard({ tokenUser: null })
			const request = makeRequest({ authorization: 'Bearer mkp_revoked' })

			await expect(
				guard.canActivate(makeContext(request))
			).rejects.toBeInstanceOf(UnauthorizedException)
			expect(request.user).toBeUndefined()
		})

		it('токен деактивованого користувача — 401', async () => {
			const { guard } = makeGuard({
				tokenUser: { id: 'u5', isActive: false }
			})
			const request = makeRequest({ authorization: 'Bearer mkp_x' })

			await expect(
				guard.canActivate(makeContext(request))
			).rejects.toThrow(
				'Ваш акаунт деактивовано. Зверніться до адміністратора.'
			)
		})

		it('чужий Bearer (не mkp_) у БД не шукаємо', async () => {
			const { guard, findByApiToken } = makeGuard({})
			const request = makeRequest({ authorization: 'Bearer eyJhbGciOi' })

			await expect(
				guard.canActivate(makeContext(request))
			).rejects.toBeInstanceOf(UnauthorizedException)
			expect(findByApiToken).not.toHaveBeenCalled()
		})

		it('сесія має пріоритет над токеном', async () => {
			const user = { id: 'u1', isActive: true }
			const { guard, findByApiToken } = makeGuard({ user })
			const request = makeRequest({
				userId: 'u1',
				authorization: 'Bearer mkp_abc'
			})

			await expect(guard.canActivate(makeContext(request))).resolves.toBe(
				true
			)
			expect(findByApiToken).not.toHaveBeenCalled()
		})
	})

	describe('персональний API-ключ', () => {
		const student = { id: 'u6', isActive: true, role: UserRole.STUDENT }

		function attempt(opts: {
			scopes: string[]
			keyAccess?: ApiKeyAccessRule
			method?: string
		}) {
			const { guard } = makeGuard({
				tokenUser: student,
				kind: ApiTokenKind.PERSONAL,
				scopes: opts.scopes,
				keyAccess: opts.keyAccess
			})
			const request = makeRequest({
				authorization: 'Bearer mkp_key',
				method: opts.method
			})
			return { request, result: guard.canActivate(makeContext(request)) }
		}

		it('з потрібним правом — проходить', async () => {
			const { request, result } = attempt({
				scopes: ['schedule:read'],
				keyAccess: { resource: 'schedule' }
			})
			await expect(result).resolves.toBe(true)
			expect(request.user).toBe(student)
		})

		it.each([
			['іншого розділу', ['grades:read'], 'GET'],
			['лише на читання для POST', ['schedule:read'], 'POST'],
			['лише на зміни для GET', ['schedule:write'], 'GET']
		])('з правом %s — 403', async (_name, scopes, method) => {
			const { request, result } = attempt({
				scopes,
				method,
				keyAccess: { resource: 'schedule' }
			})
			await expect(result).rejects.toBeInstanceOf(ForbiddenException)
			expect(request.user).toBeUndefined()
		})

		it.each<[string, ApiKeyAccessRule | undefined]>([
			['без @ApiKeyAccess', undefined],
			['з @ApiKeyDenied', { denied: true }],
			[
				'для інших ролей',
				{ resource: 'schedule', roles: [UserRole.TEACHER] }
			]
		])('маршрут %s закритий', async (_name, keyAccess) => {
			const { result } = attempt({ scopes: ['schedule:read'], keyAccess })
			await expect(result).rejects.toThrow(
				'Цей маршрут недоступний за API-ключем.'
			)
		})
	})
})
