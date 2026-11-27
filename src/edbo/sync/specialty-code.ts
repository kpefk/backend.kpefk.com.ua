/**
 * Чи може локальна спеціальність з кодом `existingCode` відповідати спеціальності
 * ЄДЕБО, у назві якої стоїть код `edeboCode` («122 Комп'ютерні науки» → "122").
 *
 * Назви спеціальностей у різних редакціях класифікатора збігаються
 * («122 Комп'ютерні науки» і «F3 Комп'ютерні науки»), тож збіг лише за назвою
 * чи за колись присвоєним edeboSpecialityId не гарантує, що це та сама
 * спеціальність — вирішує код.
 *
 * Сумісні: код ЄДЕБО невідомий; локальний код — плейсхолдер `EDEBO-*`;
 * коди рівні з точністю до суфікса колізій ("122/2" ≡ "122").
 */
export function isSpecialtyCodeCompatible(
	existingCode: string,
	edeboCode: string | null
): boolean {
	if (edeboCode === null) return true
	if (existingCode.startsWith('EDEBO-')) return true
	const base = existingCode.split('/')[0]
	return base.toUpperCase() === edeboCode.toUpperCase()
}
