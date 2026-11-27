import { redactUrl } from './redact-url'

describe('redactUrl', () => {
	it('не змінює шлях без query', () => {
		expect(redactUrl('/groups/1')).toBe('/groups/1')
	})

	it('маскує OAuth code і state', () => {
		expect(
			redactUrl(
				'/auth/oauth/callback/google?code=4/abc&state=xyz&scope=email'
			)
		).toBe(
			'/auth/oauth/callback/google?code=%5BREDACTED%5D&state=%5BREDACTED%5D&scope=email'
		)
	})

	it('маскує токени, паролі й ключі незалежно від регістру', () => {
		const result = redactUrl(
			'/x?resetToken=t1&Password=p&apiKey=k&client_secret=s&page=2'
		)
		expect(result).not.toMatch(/t1|=p&|=k&|=s&/)
		expect(result).toContain('page=2')
	})

	it('не чіпає схожі за змістом, але безпечні параметри', () => {
		expect(redactUrl('/electives?oppCode=F3')).toBe('/electives?oppCode=F3')
	})
})
