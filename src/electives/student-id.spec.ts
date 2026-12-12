import { ForbiddenException } from '@nestjs/common'

import { linkedStudentId } from './student-id'

describe('linkedStudentId', () => {
	it("бере id прив'язаного здобувача, а не id користувача", () => {
		expect(
			linkedStudentId({ id: 'user-1', student: { id: 'student-1' } })
		).toBe('student-1')
	})

	it('акаунт без здобувача — 403', () => {
		expect(() => linkedStudentId({ id: 'user-1', student: null })).toThrow(
			ForbiddenException
		)
	})
})
