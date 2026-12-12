/**
 * Статуси навчання ЄДЕБО (`historyTypeId` картки здобувача) за групами фільтра
 * `historyFilterId` методу `POST /api/studentEducations/list` (документація ЄДЕБО).
 *
 * Перелік статусів у межах фільтра може розширюватись на боці ЄДЕБО, тому
 * рішення «вибув чи ні» приймаємо за закритим набором вибулих статусів, а не
 * за переліком тих, хто навчається.
 */
export const EDBO_HISTORY_FILTER = {
	/** Навчаються: 1, 10–15, 17, 20, 21, 25, 30, 50, 61, 64, 70, 80, 81, 90 */
	STUDYING: 1,
	/** Призупинено (академ./декретна відпустка тощо): 16, 60, 62, 63, 65 */
	SUSPENDED: 2,
	/** Відраховані: 110 */
	EXPELLED: 3,
	/** Завершили навчання: 100, 101 */
	GRADUATED: 4,
	/** Фільтр не застосовується — будь-який статус */
	ANY: -1
} as const

/** Відраховано. */
export const EDBO_STATUS_EXPELLED = 110

/** Завершили навчання. */
export const EDBO_STATUSES_GRADUATED: readonly number[] = [100, 101]

/**
 * Статуси, з якими картка вже не належить до контингенту: відрахування
 * та завершення навчання. Такі картки ЄДЕБО не повертає у фільтрах
 * «навчаються» / «призупинено».
 */
export const EDBO_LEFT_STATUSES: readonly number[] = [
	EDBO_STATUS_EXPELLED,
	...EDBO_STATUSES_GRADUATED
]

/** Чи вибув здобувач (відрахований або завершив навчання). */
export function hasLeftEducation(historyTypeId: number): boolean {
	return EDBO_LEFT_STATUSES.includes(historyTypeId)
}
