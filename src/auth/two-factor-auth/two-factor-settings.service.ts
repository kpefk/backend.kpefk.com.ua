import {
	BadRequestException,
	Injectable,
	NotFoundException
} from '@nestjs/common'
import { EventEmitter2 } from '@nestjs/event-emitter'
import { TwoFactorMethod } from '@prisma/client'

import type { SecurityEventKind } from '@/notifications/notification-texts'
import {
	NotificationEvents,
	type SecurityEvent
} from '@/notifications/notification.events'
import { PrismaService } from '@/prisma/prisma.service'

import { TotpService } from './totp.service'
import { TwoFactorAuthService } from './two-factor-auth.service'

function maskEmail(email: string): string {
	const [local, domain] = email.split('@')
	if (!domain) return email
	return `${local.slice(0, 2)}***@${domain}`
}

/**
 * Керування власною двофакторною автентифікацією (TOTP / email).
 * Увімкнення та вимкнення 2FA емітить подію безпеки — модуль сповіщень
 * повідомляє користувача (in-app + push).
 */
@Injectable()
export class TwoFactorSettingsService {
	public constructor(
		private readonly prisma: PrismaService,
		private readonly totpService: TotpService,
		private readonly twoFactorAuthService: TwoFactorAuthService,
		private readonly events: EventEmitter2
	) {}

	public async status(userId: string) {
		const user = await this.prisma.user.findUnique({
			where: { id: userId },
			select: { twoFactorMethod: true, totpVerifiedAt: true, email: true }
		})
		if (!user) throw new NotFoundException('Користувача не знайдено.')
		return {
			method: user.twoFactorMethod,
			totpVerified: !!user.totpVerifiedAt,
			email: maskEmail(user.email)
		}
	}

	/** Генерує секрет TOTP; метод активується лише після {@link confirmTotpSetup}. */
	public async startTotpSetup(userId: string) {
		const user = await this.prisma.user.findUnique({
			where: { id: userId },
			select: { email: true }
		})
		if (!user) throw new NotFoundException('Користувача не знайдено.')

		const secret = this.totpService.generateSecret()
		const encryptedSecret = this.totpService.encrypt(secret)
		const otpauthUrl = this.totpService.getOtpauthUrl(user.email, secret)
		const qrCodeDataUrl =
			await this.totpService.generateQrCodeDataUrl(otpauthUrl)

		// Секрет зберігається тимчасово: totpVerifiedAt лишається null до підтвердження.
		await this.prisma.user.update({
			where: { id: userId },
			data: { totpSecret: encryptedSecret, totpVerifiedAt: null }
		})

		return { secret, otpauthUrl, qrCodeDataUrl }
	}

	public async confirmTotpSetup(userId: string, code: string) {
		const user = await this.prisma.user.findUnique({
			where: { id: userId },
			select: { totpSecret: true }
		})
		if (!user?.totpSecret) {
			throw new BadRequestException(
				'Спочатку ініціюйте налаштування TOTP.'
			)
		}

		const plainSecret = this.totpService.decrypt(user.totpSecret)
		if (!this.totpService.verify(code, plainSecret)) {
			throw new BadRequestException(
				'Невірний код. Перевірте застосунок та спробуйте знову.'
			)
		}

		await this.prisma.user.update({
			where: { id: userId },
			data: {
				twoFactorMethod: TwoFactorMethod.TOTP,
				totpVerifiedAt: new Date(),
				isTwoFactorEnabled: true
			}
		})
		this.emit(userId, 'TWO_FACTOR_ENABLED')

		return { success: true }
	}

	public async disableTotp(userId: string, code: string) {
		const user = await this.prisma.user.findUnique({
			where: { id: userId },
			select: { totpSecret: true, twoFactorMethod: true }
		})
		if (
			!user?.totpSecret ||
			user.twoFactorMethod !== TwoFactorMethod.TOTP
		) {
			throw new BadRequestException('TOTP не активовано.')
		}

		const plainSecret = this.totpService.decrypt(user.totpSecret)
		if (!this.totpService.verify(code, plainSecret)) {
			throw new BadRequestException('Невірний код Authenticator.')
		}

		await this.prisma.user.update({
			where: { id: userId },
			data: {
				twoFactorMethod: TwoFactorMethod.NONE,
				totpSecret: null,
				totpVerifiedAt: null,
				isTwoFactorEnabled: false
			}
		})
		this.emit(userId, 'TWO_FACTOR_DISABLED')

		return { success: true }
	}

	public async enableEmail(userId: string) {
		const user = await this.prisma.user.findUnique({
			where: { id: userId },
			select: { twoFactorMethod: true }
		})
		if (!user) throw new NotFoundException('Користувача не знайдено.')

		await this.prisma.user.update({
			where: { id: userId },
			data: {
				twoFactorMethod: TwoFactorMethod.EMAIL,
				isTwoFactorEnabled: true
			}
		})
		// Повторне увімкнення того самого методу — не подія безпеки.
		if (user.twoFactorMethod !== TwoFactorMethod.EMAIL) {
			this.emit(userId, 'TWO_FACTOR_ENABLED')
		}

		return { success: true }
	}

	public async disableEmail(userId: string, code: string) {
		const user = await this.prisma.user.findUnique({
			where: { id: userId },
			select: { email: true, twoFactorMethod: true }
		})
		if (!user || user.twoFactorMethod !== TwoFactorMethod.EMAIL) {
			throw new BadRequestException('Email 2FA не активовано.')
		}

		await this.twoFactorAuthService.validateTwoFactorToken(user.email, code)

		await this.prisma.user.update({
			where: { id: userId },
			data: {
				twoFactorMethod: TwoFactorMethod.NONE,
				isTwoFactorEnabled: false
			}
		})
		this.emit(userId, 'TWO_FACTOR_DISABLED')

		return { success: true }
	}

	private emit(userId: string, kind: SecurityEventKind): void {
		this.events.emit(NotificationEvents.SECURITY, {
			userId,
			kind
		} satisfies SecurityEvent)
	}
}
