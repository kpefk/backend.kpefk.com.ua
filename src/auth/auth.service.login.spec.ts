import { UnauthorizedException } from '@nestjs/common'
import type { ConfigService } from '@nestjs/config'
import { hash } from 'argon2'
import type { Request } from 'express'

import type { EdboService } from '@/edbo/core/edbo.service'
import type { MailService } from '@/libs/mail/mail.service'
import type { PrismaService } from '@/prisma/prisma.service'
import type { UserService } from '@/user/user.service'

import { AuthService, INVALID_CREDENTIALS_MESSAGE } from './auth.service'
import type { LoginDto } from './dto/login.dto'
import type { TotpService } from './two-factor-auth/totp.service'
import type { TwoFactorAuthService } from './two-factor-auth/two-factor-auth.service'

describe('AuthService.login — без розкриття існування акаунта', () => {
	const findByEmail = jest.fn()
	let service: AuthService
	let saveSession: jest.SpyInstance
	let passwordHash: string

	const req = {} as Request
	const dto = (password: string): LoginDto => ({
		email: 'user@kpefk.com.ua',
		password
	})

	beforeAll(async () => {
		passwordHash = await hash('correct-password')
	})

	beforeEach(() => {
		jest.clearAllMocks()
		service = new AuthService(
			{ findByEmail } as unknown as UserService,
			{} as ConfigService,
			{} as TwoFactorAuthService,
			{} as TotpService,
			{} as PrismaService,
			{} as MailService,
			{} as EdboService
		)
		saveSession = jest
			.spyOn(service, 'saveSession')
			.mockResolvedValue({ user: {} } as never)
	})

	const activeUser = () => ({
		id: 'u1',
		email: 'user@kpefk.com.ua',
		password: passwordHash,
		isActive: true,
		isTwoFactorEnabled: false,
		twoFactorMethod: 'NONE'
	})

	async function expectGenericFailure(promise: Promise<unknown>) {
		await expect(promise).rejects.toBeInstanceOf(UnauthorizedException)
		await expect(promise).rejects.toThrow(INVALID_CREDENTIALS_MESSAGE)
	}

	it('невідомий email → загальна 401', async () => {
		findByEmail.mockResolvedValue(null)
		await expectGenericFailure(service.login(req, dto('anything')))
		expect(saveSession).not.toHaveBeenCalled()
	})

	it('акаунт без пароля (лише OAuth) → та сама 401', async () => {
		findByEmail.mockResolvedValue({ ...activeUser(), password: null })
		await expectGenericFailure(service.login(req, dto('anything')))
	})

	it('хибний пароль → та сама 401', async () => {
		findByEmail.mockResolvedValue(activeUser())
		await expectGenericFailure(service.login(req, dto('wrong-password')))
	})

	it('деактивований акаунт з хибним паролем не розкриває статус', async () => {
		findByEmail.mockResolvedValue({ ...activeUser(), isActive: false })
		await expectGenericFailure(service.login(req, dto('wrong-password')))
	})

	it('деактивований акаунт із правильним паролем → окреме повідомлення', async () => {
		findByEmail.mockResolvedValue({ ...activeUser(), isActive: false })
		await expect(
			service.login(req, dto('correct-password'))
		).rejects.toThrow('деактивовано')
	})

	it('правильний пароль без 2FA → сесія', async () => {
		findByEmail.mockResolvedValue(activeUser())
		await service.login(req, dto('correct-password'))
		expect(saveSession).toHaveBeenCalledTimes(1)
	})
})
