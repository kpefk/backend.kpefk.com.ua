import { AttendanceStatus } from '@prisma/client'

/** Відмітка про відсутність (без поважної або з поважної причини). */
export function isAbsence(status: AttendanceStatus): boolean {
	return (
		status === AttendanceStatus.ABSENT ||
		status === AttendanceStatus.EXCUSED
	)
}

/**
 * Нове значення «відпрацьовано» для запису:
 *  - присутність / запізнення → відпрацювання не має сенсу, скидаємо;
 *  - madeUp не передано (сторінка заняття про нього не знає) → як було;
 *  - true → зберігаємо першу дату відпрацювання або ставимо поточну;
 *  - false → скидаємо.
 */
export function resolveMadeUpAt(
	status: AttendanceStatus,
	madeUp: boolean | undefined,
	previous: Date | null,
	now: Date
): Date | null {
	if (!isAbsence(status)) return null
	if (madeUp === undefined) return previous
	return madeUp ? (previous ?? now) : null
}
