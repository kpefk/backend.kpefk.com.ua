import { ExecutionContext, UnauthorizedException } from '@nestjs/common'
import type { Reflector } from '@nestjs/core'

import type { UserService } from '@/user/user.service'

import { AuthGuard } from './auth.guard'

interface FakeRequest {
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
}): FakeRequest {
	return {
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
}) {
	const findById = jest.fn(() =>
		opts.user
			? Promise.resolve(opts.user)
			: Promise.reject(new Error('not found'))
	)
	const userService = { findById } as unknown as UserService
	const reflector = {
		getAllAndOverride: jest.fn().mockReturnValue(opts.isPublic ?? false)
	} as unknown as Reflector
	return { guard: new AuthGuard(userService, reflector), findById }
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
})
