import { BadRequestException, UnauthorizedException } from '@nestjs/common'
import type { User } from '@prisma/client'
import type { Request } from 'express'

import type { UserService } from '@/user/user.service'

import type { SecondFactorService } from '../two-factor-auth/second-factor.service'

import { PENDING_OAUTH_LOGIN_MAX_ATTEMPTS } from './oauth-login.util'
import { OAuthTwoFactorService } from './oauth-two-factor.service'

type Pending = NonNullable<Request['session']['pendingOAuthLogin']>

interface FakeSession {
	userId?: string
	pendingOAuthLogin?: Pending
	save: (cb: (err?: unknown) => void) => void
	regenerate: (cb: (err?: unknown) => void) => void
}

function makeReq(pending?: Pending): { req: Request; session: FakeSession } {
	const session: FakeSession = {
		pendingOAuthLogin: pending,
		save: cb => cb(),
		regenerate: cb => {
			// Як express-session: нова сесія без попередніх даних.
			delete session.pendingOAuthLogin
			cb()
		}
	}
	return { req: { session } as unknown as Request, session }
}

const user = {
	id: 'u1',
	email: 'user@kpefk.com.ua',
	isActive: true,
	isTwoFactorEnabled: false,
	twoFactorMethod: 'TOTP',
	totpSecret: 'enc'
} as unknown as User

describe('OAuthTwoFactorService', () => {
	const findById = jest.fn()
	const markLoggedIn = jest.fn()
	const challenge = jest.fn()
	const verify = jest.fn()
	const methodFor = jest.fn()

	const service = new OAuthTwoFactorService(
		{ findById, markLoggedIn } as unknown as UserService,
		{ challenge, verify, methodFor } as unknown as SecondFactorService
	)

	const pending = (over: Partial<Pending> = {}): Pending => ({
		userId: 'u1',
		method: 'TOTP',
		expiresAt: Date.now() + 60_000,
		failedAttempts: 0,
		...over
	})

	beforeEach(() => {
		jest.clearAllMocks()
		findById.mockResolvedValue(user)
		markLoggedIn.mockImplementation((u: User) => Promise.resolve(u))
		methodFor.mockReturnValue('TOTP')
	})

	it('start надсилає виклик і зберігає незавершений вхід без userId', async () => {
		const { req, session } = makeReq()

		await service.start(req, user, 'EMAIL')

		expect(challenge).toHaveBeenCalledWith(user, 'EMAIL')
		expect(session.userId).toBeUndefined()
		expect(session.pendingOAuthLogin).toMatchObject({
			userId: 'u1',
			method: 'EMAIL',
			failedAttempts: 0
		})
	})

	it('вірний код видає сесію і прибирає незавершений вхід', async () => {
		const { req, session } = makeReq(pending())

		const result = await service.complete(req, '123456')

		expect(verify).toHaveBeenCalledWith(user, 'TOTP', '123456')
		expect(session.userId).toBe('u1')
		expect(session.pendingOAuthLogin).toBeUndefined()
		expect(result.user).toBeDefined()
	})

	it('без незавершеного входу — oauth_session_expired', async () => {
		const { req } = makeReq()
		await expect(service.complete(req, '123456')).rejects.toBeInstanceOf(
			UnauthorizedException
		)
		expect(verify).not.toHaveBeenCalled()
	})

	it('прострочений вхід скасовується', async () => {
		const { req, session } = makeReq(pending({ expiresAt: Date.now() - 1 }))
		await expect(service.complete(req, '123456')).rejects.toBeInstanceOf(
			UnauthorizedException
		)
		expect(session.pendingOAuthLogin).toBeUndefined()
		expect(session.userId).toBeUndefined()
	})

	it('деактивований акаунт не входить навіть з вірним кодом', async () => {
		findById.mockResolvedValue({ ...user, isActive: false })
		const { req, session } = makeReq(pending())
		await expect(service.complete(req, '123456')).rejects.toBeInstanceOf(
			UnauthorizedException
		)
		expect(session.userId).toBeUndefined()
	})

	it('хибний код рахує спроби, після ліміту вхід скасовується', async () => {
		verify.mockRejectedValue(new BadRequestException('wrong'))
		const { req, session } = makeReq(pending())

		await expect(service.complete(req, '000000')).rejects.toBeInstanceOf(
			BadRequestException
		)
		expect(session.pendingOAuthLogin?.failedAttempts).toBe(1)

		session.pendingOAuthLogin!.failedAttempts =
			PENDING_OAUTH_LOGIN_MAX_ATTEMPTS - 1
		await expect(service.complete(req, '000000')).rejects.toBeInstanceOf(
			UnauthorizedException
		)
		expect(session.pendingOAuthLogin).toBeUndefined()
		expect(session.userId).toBeUndefined()
	})
})
