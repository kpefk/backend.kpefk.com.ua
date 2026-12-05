/**
 * Транслітерація українського тексту латиницею за офіційною таблицею
 * (постанова КМУ від 27.01.2010 № 55) — так само формуються корпоративні
 * адреси коледжу (o.khorunzhyi@…).
 *
 * Літери є, ї, й, ю, я на початку слова дають ye, yi, y, yu, ya, в інших
 * позиціях — ie, i, i, iu, ia; «зг» → «zgh»; м'який знак і апостроф опускаються.
 */
const BASE: Record<string, string> = {
	а: 'a',
	б: 'b',
	в: 'v',
	г: 'h',
	ґ: 'g',
	д: 'd',
	е: 'e',
	є: 'ie',
	ж: 'zh',
	з: 'z',
	и: 'y',
	і: 'i',
	ї: 'i',
	й: 'i',
	к: 'k',
	л: 'l',
	м: 'm',
	н: 'n',
	о: 'o',
	п: 'p',
	р: 'r',
	с: 's',
	т: 't',
	у: 'u',
	ф: 'f',
	х: 'kh',
	ц: 'ts',
	ч: 'ch',
	ш: 'sh',
	щ: 'shch',
	ь: '',
	ю: 'iu',
	я: 'ia',
	// Літери не з української абетки (помилки введення в ЄДЕБО) — найближчий відповідник.
	ё: 'io',
	ы: 'y',
	э: 'e',
	ъ: ''
}

const WORD_START: Record<string, string> = {
	є: 'ye',
	ї: 'yi',
	й: 'y',
	ю: 'yu',
	я: 'ya'
}

const APOSTROPHES = /['’ʼ`]/g

export function transliterateUk(text: string): string {
	const source = text.toLowerCase().replace(APOSTROPHES, '')
	let result = ''
	let atWordStart = true
	for (let i = 0; i < source.length; i++) {
		const ch = source[i] ?? ''
		if (ch === 'г' && source[i - 1] === 'з') {
			result += 'gh'
		} else if (atWordStart && WORD_START[ch] !== undefined) {
			result += WORD_START[ch]
		} else {
			result += BASE[ch] ?? ch
		}
		atWordStart = !/[\p{L}]/u.test(ch)
	}
	return result
}

/** «Прізвище Ім'я По батькові» → «prizvyshche-imia-po-batkovi». */
export function slugifyUk(
	...parts: readonly (string | null | undefined)[]
): string {
	return transliterateUk(parts.filter(Boolean).join(' '))
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
}
