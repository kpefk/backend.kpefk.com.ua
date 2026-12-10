import type { ConfigService } from '@nestjs/config'
import type { Request, Response } from 'express'

import type { UserService } from '@/user/user.service'

import { SecondFactorService } from '../two-factor-auth/second-factor.service'

import { isValidOAuthState } from './oauth-state.util'
import type { OAuthTwoFactorService } from './oauth-two-factor.service'
import { OAuthController } from './oauth.controller'
import type { ProviderService } from './provider.service'

const FRONTEND = 'https://my.kpefk.com.ua'

interface FakeSession {
	oauthState?: string
	userId?: string
	save: (cb: (err?: unknown) => void) => void
	regenerate: (cb: (err?: unknown) => void) => void
}

function makeReq(session: Partial<FakeSession> = {}): {
	req: Request
	session: FakeSession
} {
	const fake: FakeSession = {
		save: cb => cb(),
		regenerate: cb => cb(),
		...session
	}
	return { req: { session: fake } as unknown as Request, session: fake }
}

function makeRes(): { res: Response; redirect: jest.Mock } {
	const redirect = jest.fn()
	return { res: { redirect } as unknown as Response, redirect }
}

describe('OAuthController', () => {
	const getAuthUrl = jest.fn(
		(state: string) => `https://accounts/auth?state=${state}`
	)
	const findUserByCode = jest.fn()
	const findByEmail = jest.fn()
	const markLoggedIn = jest.fn()
	const startTwoFactor = jest.fn()

	const controller = new OAuthController(
		{
			findByService: () => ({ getAuthUrl, findUserByCode })
		} as unknown as ProviderService,
		{ findByEmail, markLoggedIn } as unknown as UserService,
		{ getOrThrow: () => FRONTEND } as unknown as ConfigService,
		// methodFor — чиста логіка, залежності не потрібні.
		new SecondFactorService(
			{} as ConstructorParameters<typeof SecondFactorService>[0],
			{} as ConstructorParameters<typeof SecondFactorService>[1]
		),
		{ start: startTwoFactor } as unknown as OAuthTwoFactorService
	)

	beforeEach(() => jest.clearAllMocks())

	describe('connect', () => {
		it('зберігає state у сесії і передає його провайдеру', () => {
			const { req, session } = makeReq()
			const { res, redirect } = makeRes()

			controller.connect('google', req, res)

			expect(session.oauthState).toEqual(expect.any(String))
			expect(session.oauthState!.length).toBeGreaterThanOrEqual(43)
			expect(getAuthUrl).toHaveBeenCalledWith(session.oauthState)
			expect(redirect).toHaveBeenCalledWith(
				`https://accounts/auth?state=${session.oauthState}`
			)
		})

		it('щоразу генерує новий state', () => {
			const first = makeReq()
			const second = makeReq()
			controller.connect('google', first.req, makeRes().res)
			controller.connect('google', second.req, makeRes().res)
			expect(first.session.oauthState).not.toEqual(
				second.session.oauthState
			)
		})
	})

	describe('callback', () => {
		const activeUser = {
			id: 'u1',
			isActive: true,
			isTwoFactorEnabled: false,
			twoFactorMethod: 'NONE'
		}

		beforeEach(() => {
			findUserByCode.mockResolvedValue({ email: 'user@kpefk.com.ua' })
		})

		it('відхиляє callback без state у сесії', async () => {
			const { req } = makeReq()
			const { res, redirect } = makeRes()

			await controller.callback('google', 'code', 'forged', req, res)

			expect(findUserByCode).not.toHaveBeenCalled()
			expect(redirect).toHaveBeenCalledWith(
				`${FRONTEND}/sign-in?error=oauth_failed`
			)
		})

		it('відхиляє callback з невідповідним state і робить state одноразовим', async () => {
			const { req, session } = makeReq({ oauthState: 'expected' })
			const { res, redirect } = makeRes()

			await controller.callback('google', 'code', 'other', req, res)

			expect(session.oauthState).toBeUndefined()
			expect(findUserByCode).not.toHaveBeenCalled()
			expect(redirect).toHaveBeenCalledWith(
				`${FRONTEND}/sign-in?error=oauth_failed`
			)
		})

		it('видає сесію при валідному state для акаунта без 2FA', async () => {
			findByEmail.mockResolvedValue(activeUser)
			const { req, session } = makeReq({ oauthState: 'expected' })
			const { res, redirect } = makeRes()

			await controller.callback('google', 'code', 'expected', req, res)

			expect(session.userId).toBe('u1')
			expect(markLoggedIn).toHaveBeenCalledWith(activeUser)
			expect(redirect).toHaveBeenCalledWith(`${FRONTEND}/dashboard`)
		})

		it.each([
			['EMAIL', false, 'email'],
			['TOTP', false, 'totp'],
			['NONE', true, 'email']
		])(
			'для акаунта з 2FA (method=%s, legacyFlag=%s) не видає сесію, а запитує код',
			async (twoFactorMethod, isTwoFactorEnabled, expectedParam) => {
				findByEmail.mockResolvedValue({
					...activeUser,
					twoFactorMethod,
					isTwoFactorEnabled
				})
				const { req, session } = makeReq({ oauthState: 'expected' })
				const { res, redirect } = makeRes()

				await controller.callback(
					'google',
					'code',
					'expected',
					req,
					res
				)

				expect(session.userId).toBeUndefined()
				expect(markLoggedIn).not.toHaveBeenCalled()
				expect(startTwoFactor).toHaveBeenCalledWith(
					req,
					expect.objectContaining({ id: 'u1' }),
					expectedParam.toUpperCase()
				)
				expect(redirect).toHaveBeenCalledWith(
					`${FRONTEND}/sign-in?two_factor=${expectedParam}`
				)
			}
		)
	})
})

describe('isValidOAuthState', () => {
	it.each([
		[undefined, 'x', false],
		['x', undefined, false],
		['x', ['x'], false],
		['abc', 'abcd', false],
		['abc', 'abd', false],
		['abc', 'abc', true]
	])('expected=%p received=%p → %p', (expected, received, result) => {
		expect(isValidOAuthState(expected, received)).toBe(result)
	})
})
