import { effectiveTwoFactorMethod } from '../two-factor-auth/two-factor-method.util'
import type { TwoFactorSettings } from '../two-factor-auth/two-factor-method.util'

/**
 * Коди відмови входу через Google — спільні для веб-callback (query
 * `?error=`) і мобільного входу (поле `error` у JSON), щоб клієнти
 * обробляли їх однаково.
 */
export type OAuthLoginError =
	'account_not_found' | 'account_inactive' | 'two_factor_required'

/**
 * Чи можна видати сесію за підтвердженою Google поштою:
 * - акаунт має існувати (реєстрація лише через форму);
 * - акаунт активний;
 * - без 2FA: Google підтверджує лише володіння поштою, а не другий фактор,
 *   тож для акаунтів з 2FA вхід — лише паролем і кодом (AuthService.login).
 *
 * @returns null — вхід дозволено, інакше код відмови.
 */
export function oauthLoginRefusal(
	user: (TwoFactorSettings & { isActive: boolean }) | null
): OAuthLoginError | null {
	if (!user) return 'account_not_found'
	if (!user.isActive) return 'account_inactive'
	if (effectiveTwoFactorMethod(user) !== 'NONE') return 'two_factor_required'
	return null
}
