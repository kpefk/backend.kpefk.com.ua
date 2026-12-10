import { oauthLoginRefusal } from './oauth-login.util'

const user = { isActive: true }

describe('oauthLoginRefusal — спільні правила веб- і мобільного входу через Google', () => {
	it('активний акаунт — перший фактор прийнято (2FA перевіряє викликач)', () => {
		expect(oauthLoginRefusal(user)).toBeNull()
	})

	it('немає акаунта / деактивований', () => {
		expect(oauthLoginRefusal(null)).toBe('account_not_found')
		expect(oauthLoginRefusal({ ...user, isActive: false })).toBe(
			'account_inactive'
		)
	})
})
