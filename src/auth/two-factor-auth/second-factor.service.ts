import { Injectable, UnauthorizedException } from '@nestjs/common'
import type { User } from '@prisma/client'

import { TotpService } from './totp.service'
import { TwoFactorAuthService } from './two-factor-auth.service'
import { effectiveTwoFactorMethod } from './two-factor-method.util'

export type SecondFactorMethod = 'EMAIL' | 'TOTP'

/**
 * Другий фактор для входів, де перший фактор — не пароль (вхід через
 * Google): Google підтверджує лише володіння поштою, тож для акаунтів з 2FA
 * сесію видаємо тільки після коду з пошти або Authenticator.
 */
@Injectable()
export class SecondFactorService {
	public constructor(
		private readonly twoFactorAuthService: TwoFactorAuthService,
		private readonly totpService: TotpService
	) {}

	/** Спосіб 2FA або null, якщо другий фактор не потрібен. */
	public methodFor(user: User): SecondFactorMethod | null {
		const method = effectiveTwoFactorMethod(user)
		return method === 'NONE' ? null : method
	}

	/**
	 * Запускає перевірку: для EMAIL надсилає код на пошту.
	 * @returns Підказка для користувача.
	 */
	public async challenge(
		user: User,
		method: SecondFactorMethod
	): Promise<string> {
		if (method === 'EMAIL') {
			await this.twoFactorAuthService.sendTwoFactorToken(user.email)
			return 'Ми надіслали код підтвердження на вашу пошту. Введіть його, щоб завершити вхід.'
		}
		return 'Введіть 6-значний код з програми Authenticator, щоб завершити вхід.'
	}

	/** Перевіряє код; кидає виняток, якщо код хибний або прострочений. */
	public async verify(
		user: User,
		method: SecondFactorMethod,
		code: string
	): Promise<void> {
		if (method === 'EMAIL') {
			await this.twoFactorAuthService.validateTwoFactorToken(
				user.email,
				code
			)
			return
		}
		if (!user.totpSecret) {
			throw new UnauthorizedException(
				'TOTP secret not configured. Contact administrator.'
			)
		}
		const plainSecret = this.totpService.decrypt(user.totpSecret)
		if (!this.totpService.verify(code, plainSecret)) {
			throw new UnauthorizedException(
				'Невірний код Authenticator. Перевірте застосунок та спробуйте знову.'
			)
		}
	}
}
