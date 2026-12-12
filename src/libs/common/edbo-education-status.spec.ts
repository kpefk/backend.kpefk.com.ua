import { hasLeftEducation } from './edbo-education-status'

describe('hasLeftEducation', () => {
	it.each([110, 100, 101])('статус %i — вибув', status => {
		expect(hasLeftEducation(status)).toBe(true)
	})

	it.each([1, 10, 25, 90, 16, 60, 65])(
		'статус %i — у контингенті',
		status => {
			expect(hasLeftEducation(status)).toBe(false)
		}
	)
})
