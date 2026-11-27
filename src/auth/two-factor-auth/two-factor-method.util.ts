import type { TwoFactorMethod } from '@prisma/client'

/** Поля користувача, що визначають спосіб 2FA. */
export interface TwoFactorSettings {
	isTwoFactorEnabled: boolean
	twoFactorMethod: TwoFactorMethod
}

/**
 * Ефективний спосіб 2FA користувача.
 *
 * Зворотна сумісність: `isTwoFactorEnabled=true` при `twoFactorMethod=NONE`
 * (записи до міграції способів 2FA) трактується як EMAIL, щоб такі
 * користувачі не втратили другий фактор.
 */
export function effectiveTwoFactorMethod(
	user: TwoFactorSettings
): TwoFactorMethod {
	return user.twoFactorMethod === 'NONE' && user.isTwoFactorEnabled
		? 'EMAIL'
		: user.twoFactorMethod
}
