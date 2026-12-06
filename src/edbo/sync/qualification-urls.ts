/**
 * Посилання (сертифікат, курс), які викладач додав до записів ПК у профілі.
 *
 * Синк ЄДЕБО щоразу видаляє й заново створює записи EDEBO_PARSED, тож
 * посилання переносимо на новий запис того самого курсу: спершу за вихідним
 * рядком з ЄДЕБО (rawText), а якщо відділ кадрів його підправив — за назвою
 * курсу й датою закінчення.
 */

export interface UpgradeUrlSource {
	rawText: string | null
	courseName: string
	endDate: Date
	url: string | null
}

export interface UpgradeIdentity {
	rawText: string | null
	courseName: string
	endDate: Date
}

function courseKey(courseName: string, endDate: Date): string {
	return `${courseName.trim().toLowerCase()}|${endDate.toISOString().slice(0, 10)}`
}

/** Повертає функцію: новий запис → збережене посилання (або null). */
export function buildUpgradeUrlLookup(
	existing: readonly UpgradeUrlSource[]
): (upgrade: UpgradeIdentity) => string | null {
	const byRaw = new Map<string, string>()
	const byCourse = new Map<string, string>()
	for (const row of existing) {
		if (!row.url) continue
		if (row.rawText) byRaw.set(row.rawText.trim(), row.url)
		byCourse.set(courseKey(row.courseName, row.endDate), row.url)
	}
	return upgrade =>
		(upgrade.rawText ? byRaw.get(upgrade.rawText.trim()) : undefined) ??
		byCourse.get(courseKey(upgrade.courseName, upgrade.endDate)) ??
		null
}
