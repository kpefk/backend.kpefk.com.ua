import { ForbiddenException } from '@nestjs/common'

/**
 * Id здобувача, прив'язаного до поточного акаунта.
 *
 * `AuthGuard` кладе в `req.user` результат `UserService.findById`, де здобувач —
 * вкладений об'єкт `student`, а не поле `studentId`. Раніше тут брався
 * `user.studentId ?? user.id`, тобто id користувача замість id здобувача:
 * «Мої блоки ВК» завжди були порожні, а вибір ВК падав на FK (500).
 */
export function linkedStudentId(user: unknown): string {
	const studentId = (user as { student?: { id?: string } | null }).student?.id
	if (!studentId) {
		throw new ForbiddenException(
			"Акаунт не прив'язаний до здобувача освіти."
		)
	}
	return studentId
}
