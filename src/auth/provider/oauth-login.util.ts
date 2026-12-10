/**
 * Коди відмови входу через Google — спільні для веб-callback (query
 * `?error=`) і мобільного входу (поле `error` у JSON), щоб клієнти
 * обробляли їх однаково.
 *
 * `two_factor_required` — не остаточна відмова: акаунт має 2FA, і вхід
 * завершується кодом другого фактора (веб — POST /auth/oauth/two-factor,
 * мобільний — повтор запиту з полем `code`).
 */
export type OAuthLoginError =
	'account_not_found' | 'account_inactive' | 'two_factor_required'

/**
 * Чи може акаунт увійти за підтвердженою Google поштою:
 * - акаунт має існувати (реєстрація лише через форму);
 * - акаунт активний.
 *
 * 2FA тут не перевіряється: Google підтверджує лише володіння поштою, тож
 * для акаунтів з 2FA викликач додатково вимагає код (SecondFactorService).
 *
 * @returns null — перший фактор прийнято, інакше код відмови.
 */
export function oauthLoginRefusal(
	user: { isActive: boolean } | null
): Exclude<OAuthLoginError, 'two_factor_required'> | null {
	if (!user) return 'account_not_found'
	if (!user.isActive) return 'account_inactive'
	return null
}

/** Скільки живе незавершений вхід через Google, що чекає на код 2FA. */
export const PENDING_OAUTH_LOGIN_TTL_MS = 10 * 60 * 1000

/** Після стількох хибних кодів незавершений вхід скасовується. */
export const PENDING_OAUTH_LOGIN_MAX_ATTEMPTS = 5
