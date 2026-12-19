import { ExecutionContext, UnauthorizedException } from '@nestjs/common'
import type { Reflector } from '@nestjs/core'

import type { UserService } from '@/user/user.service'

import { AuthGuard } from './auth.guard'

interface FakeRequest {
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
}): FakeRequest {
	return {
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
	tokenUser?: { id: string; isActive: boolean } | null
}) {
	const findById = jest.fn(() =>
		opts.user
			? Promise.resolve(opts.user)
			: Promise.reject(new Error('not found'))
	)
	const findByApiToken = jest.fn(() =>
		Promise.resolve(opts.tokenUser ?? null)
	)
	const userService = { findById, findByApiToken } as unknown as UserService
	const reflector = {
		getAllAndOverride: jest.fn().mockReturnValue(opts.isPublic ?? false)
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
})
