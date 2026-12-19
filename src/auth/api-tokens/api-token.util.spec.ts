import {
	extractBearerToken,
	generateApiToken,
	generateUserCode,
	hashSecret,
	normalizeUserCode
} from './api-token.util'

describe('api-token.util', () => {
	it('токен має префікс mkp_ і 256 біт випадковості', () => {
		const token = generateApiToken()
		expect(token).toMatch(/^mkp_[A-Za-z0-9_-]{43}$/)
		expect(generateApiToken()).not.toBe(token)
	})

	it('хеш детермінований і не містить сирого токена', () => {
		expect(hashSecret('mkp_a')).toBe(hashSecret('mkp_a'))
		expect(hashSecret('mkp_a')).toHaveLength(64)
		expect(hashSecret('mkp_a')).not.toContain('mkp_a')
	})

	it('user_code — XXXX-XXXX без голосних і цифр', () => {
		for (let i = 0; i < 50; i++) {
			expect(generateUserCode()).toMatch(
				/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/
			)
		}
	})

	it('введений код нормалізується: регістр, пробіли, без дефіса', () => {
		expect(normalizeUserCode('bcdf-ghjk')).toBe('BCDF-GHJK')
		expect(normalizeUserCode(' BCDF GHJK ')).toBe('BCDF-GHJK')
		expect(normalizeUserCode('BCDFGHJK')).toBe('BCDF-GHJK')
	})

	it('явно не код — null (голосні, довжина)', () => {
		expect(normalizeUserCode('ABCD-EFGH')).toBeNull()
		expect(normalizeUserCode('BCDF-GHJ')).toBeNull()
		expect(normalizeUserCode('')).toBeNull()
	})

	it('Bearer: лише наші токени', () => {
		expect(extractBearerToken('Bearer mkp_x')).toBe('mkp_x')
		expect(extractBearerToken('bearer  mkp_x ')).toBe('mkp_x')
		expect(extractBearerToken('Bearer eyJ.x.y')).toBeNull()
		expect(extractBearerToken('Basic mkp_x')).toBeNull()
		expect(extractBearerToken(undefined)).toBeNull()
	})
})
