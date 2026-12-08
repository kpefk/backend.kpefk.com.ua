import { oauthLoginRefusal } from './oauth-login.util'

const user = {
	isActive: true,
	isTwoFactorEnabled: false,
	twoFactorMethod: 'NONE' as const
}

describe('oauthLoginRefusal — спільні правила веб- і мобільного входу через Google', () => {
	it('активний акаунт без 2FA — вхід дозволено', () => {
		expect(oauthLoginRefusal(user)).toBeNull()
	})

	it('немає акаунта / деактивований', () => {
		expect(oauthLoginRefusal(null)).toBe('account_not_found')
		expect(oauthLoginRefusal({ ...user, isActive: false })).toBe(
			'account_inactive'
		)
	})

	it('2FA (включно зі старим isTwoFactorEnabled без методу) — відмова', () => {
		expect(oauthLoginRefusal({ ...user, twoFactorMethod: 'TOTP' })).toBe(
			'two_factor_required'
		)
		expect(oauthLoginRefusal({ ...user, isTwoFactorEnabled: true })).toBe(
			'two_factor_required'
		)
	})
})
