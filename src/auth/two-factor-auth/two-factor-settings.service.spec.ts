import { BadRequestException } from '@nestjs/common'
import type { EventEmitter2 } from '@nestjs/event-emitter'
import { TwoFactorMethod } from '@prisma/client'

import { NotificationEvents } from '@/notifications/notification.events'
import type { PrismaService } from '@/prisma/prisma.service'

import type { TotpService } from './totp.service'
import type { TwoFactorAuthService } from './two-factor-auth.service'
import { TwoFactorSettingsService } from './two-factor-settings.service'

function setup(user: Record<string, unknown> | null, totpValid = true) {
	const emit = jest.fn()
	const update = jest.fn(
		(args: { data: { twoFactorMethod?: TwoFactorMethod } }) =>
			Promise.resolve(args)
	)
	const prisma = {
		user: { findUnique: jest.fn().mockResolvedValue(user), update }
	} as unknown as PrismaService
	const totp = {
		decrypt: jest.fn().mockReturnValue('secret'),
		verify: jest.fn().mockReturnValue(totpValid)
	} as unknown as TotpService
	const twoFactorAuth = {
		validateTwoFactorToken: jest.fn().mockResolvedValue(true)
	} as unknown as TwoFactorAuthService
	const service = new TwoFactorSettingsService(prisma, totp, twoFactorAuth, {
		emit
	} as unknown as EventEmitter2)
	return { service, emit, update }
}

const securityEvent = (kind: string) => [
	NotificationEvents.SECURITY,
	{ userId: 'u1', kind }
]

describe('TwoFactorSettingsService — події безпеки', () => {
	it('підтвердження TOTP → TWO_FACTOR_ENABLED', async () => {
		const { service, emit, update } = setup({ totpSecret: 'enc' })
		await service.confirmTotpSetup('u1', '123456')
		expect(update.mock.calls[0][0].data.twoFactorMethod).toBe(
			TwoFactorMethod.TOTP
		)
		expect(emit).toHaveBeenCalledWith(
			...securityEvent('TWO_FACTOR_ENABLED')
		)
	})

	it('невірний код TOTP — без змін і без події', async () => {
		const { service, emit, update } = setup({ totpSecret: 'enc' }, false)
		await expect(service.confirmTotpSetup('u1', '000000')).rejects.toThrow(
			BadRequestException
		)
		expect(update).not.toHaveBeenCalled()
		expect(emit).not.toHaveBeenCalled()
	})

	it('вимкнення TOTP → TWO_FACTOR_DISABLED', async () => {
		const { service, emit } = setup({
			totpSecret: 'enc',
			twoFactorMethod: TwoFactorMethod.TOTP
		})
		await service.disableTotp('u1', '123456')
		expect(emit).toHaveBeenCalledWith(
			...securityEvent('TWO_FACTOR_DISABLED')
		)
	})

	it('увімкнення email 2FA → подія лише при зміні методу', async () => {
		const first = setup({ twoFactorMethod: TwoFactorMethod.NONE })
		await first.service.enableEmail('u1')
		expect(first.emit).toHaveBeenCalledWith(
			...securityEvent('TWO_FACTOR_ENABLED')
		)

		const again = setup({ twoFactorMethod: TwoFactorMethod.EMAIL })
		await again.service.enableEmail('u1')
		expect(again.emit).not.toHaveBeenCalled()
	})

	it('вимкнення email 2FA → TWO_FACTOR_DISABLED', async () => {
		const { service, emit } = setup({
			email: 'a@kpefk.com.ua',
			twoFactorMethod: TwoFactorMethod.EMAIL
		})
		await service.disableEmail('u1', '123456')
		expect(emit).toHaveBeenCalledWith(
			...securityEvent('TWO_FACTOR_DISABLED')
		)
	})
})
