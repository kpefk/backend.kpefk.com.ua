/**
 * Нечітке зіставлення назви дисципліни з тарифікації з назвою ОК у плані/РНП.
 *
 * Тарифікацію заповнюють вручну, тож назви там скорочені й «поплилі»:
 * «Нарисна геомет. та інженерна графіка», «ВК Статистика», «Іноземна мова за
 * проф. спрям.», «Web технології та web дизайн», одруківки. Точне порівняння
 * на реальному файлі 2026/2027 не знаходило половини назв.
 *
 * Зіставлення завжди звужене до дисциплін РНП тих груп, що вказані в рядку
 * (десятки назв, не сотні) — тому ліберальні правила тут безпечні.
 */

/** Сполучники/прийменники, яких може не бути в одній із назв. */
const STOPWORDS = new Set(['та', 'і', 'й', 'в', 'у', 'з', 'із', 'до', 'на'])

/** Усталені абревіатури тарифікації → повна форма з навчального плану. */
const ACRONYMS: ReadonlyMap<string, string> = new Map([
	['бжд', 'безпека життєдіяльності'],
	['то', 'технічного обслуговування'],
	['пра', 'поточного ремонту автомобілів'],
	// «НП/ВП з організації …» — навчальна/виробнича практика; у плані вид практики
	// зазвичай не пишуть («Практика з організації пасажирських перевезень»).
	['нп', 'практика'],
	['вп', 'практика']
])

/**
 * Предмет ЗСО → ОПП-компонент, у складі якого він викладається (інтегрований
 * курс). Тарифікація пише назву ЗСО, а в плані години закріплені за ОК:
 * «Біологія і екологія» → ОК «Основи екології».
 */
const INTEGRATED_SUBJECTS: ReadonlyMap<string, string> = new Map([
	['біологія і екологія', 'основи екології']
])

/**
 * Латиниця, візуально тотожна кирилиці. Замінюється в обох назвах однаково,
 * тож «AI» у плані збігається з кириличним «АІ» у тарифікації.
 */
const LATIN_TO_CYRILLIC: Record<string, string> = {
	a: 'а',
	c: 'с',
	e: 'е',
	i: 'і',
	o: 'о',
	p: 'р',
	x: 'х',
	y: 'у'
}

interface NameToken {
	text: string
	/** Токен закінчувався крапкою («геомет.») — порівнюємо як префікс. */
	isAbbreviation: boolean
}

/**
 * Приводить назву до порівнюваного вигляду: нижній регістр, без апострофів,
 * лапок і префікса «ВК» (вибірковий компонент), «проєкт» → «проект».
 * Крапки лишаються — вони позначають скорочення.
 */
export function normalizeSubjectName(raw: string): string {
	let s = raw
		.toLowerCase()
		.replace(/['’ʼ`]/g, '')
		.replace(/[«»"“”*]/g, ' ')
		.replace(/проєкт/g, 'проект')
		.replace(/[,;:!?–—/\\-]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
	s = s.replace(/^(в\.?\s?к\.?)\s+/, '')
	return s
		.replace(/[aceiopxy]/g, ch => LATIN_TO_CYRILLIC[ch] ?? ch)
		.split(' ')
		.map(word => ACRONYMS.get(word) ?? word)
		.join(' ')
}

/** Назва без уточнень у дужках: «Іноземна мова (без ділення)» → «Іноземна мова». */
function stripParenthetical(raw: string): string {
	return raw.replace(/\([^)]*\)/g, ' ')
}

function tokenize(normalized: string): NameToken[] {
	return normalized
		.replace(/[()]/g, ' ')
		.split(/\s+/)
		.filter(Boolean)
		.flatMap(word =>
			// «навант.-розвант.» уже розбито по дефісу; «тех.вимір.» — розбиваємо по крапці.
			word.split(/(?<=\.)(?=[^.])/).map(part => ({
				text: part.replace(/\.+$/, ''),
				isAbbreviation: part.endsWith('.')
			}))
		)
		.filter(t => t.text !== '')
}

/**
 * Скорочення можуть бути з будь-якого боку: тарифікація пише «проф. спрям.» при
 * повній назві в плані, а план — «Укр. мова» при повній назві в тарифікації.
 */
function tokenMatches(a: NameToken, b: NameToken): boolean {
	if (a.text === b.text) return true
	if (a.isAbbreviation && b.text.startsWith(a.text)) return true
	return b.isAbbreviation && a.text.startsWith(b.text)
}

/**
 * Впорядковане зіставлення токенів: кожен токен тарифікації має знайти
 * відповідник у тому самому порядку; сполучники з обох боків пропускаються.
 *
 * @returns 1 — повний збіг; 0.85 — у плані є додаткові слова в кінці
 *   («Бухгалтерський облік» ↔ «Бухгалтерський облік (загальна теорія)»);
 *   0 — не збігається.
 */
function orderedTokenScore(source: NameToken[], target: NameToken[]): number {
	let j = 0
	for (const token of source) {
		if (STOPWORDS.has(token.text)) continue
		while (j < target.length && STOPWORDS.has(target[j].text)) j++
		if (j >= target.length || !tokenMatches(token, target[j])) return 0
		j++
	}
	const rest = target.slice(j).filter(t => !STOPWORDS.has(t.text))
	return rest.length === 0 ? 1 : 0.85
}

function bigrams(s: string): Map<string, number> {
	const letters = s.replace(/[^a-zа-яіїєґ0-9]/g, '')
	const map = new Map<string, number>()
	for (let i = 0; i < letters.length - 1; i++) {
		const bg = letters.slice(i, i + 2)
		map.set(bg, (map.get(bg) ?? 0) + 1)
	}
	return map
}

/** Коефіцієнт Дайса на біграмах — ловить одруківки («осаіта» ↔ «освіта»). */
function diceSimilarity(a: string, b: string): number {
	const ba = bigrams(a)
	const bb = bigrams(b)
	let total = 0
	let overlap = 0
	for (const n of ba.values()) total += n
	for (const n of bb.values()) total += n
	for (const [bg, n] of ba) overlap += Math.min(n, bb.get(bg) ?? 0)
	return total === 0 ? 0 : (2 * overlap) / total
}

const FUZZY_THRESHOLD = 0.8

/**
 * Оцінка схожості назви з тарифікації на назву ОК (0 — не схожа, 1 — точно).
 * Порядок правил відображає довіру: точний збіг > скорочення > одруківка.
 */
export function scoreSubjectName(tariffName: string, planName: string): number {
	// Назва в дужках у плані — друга назва того самого ОК: інтегрований
	// «Основи екології (* Біологія і екологія)» тарифікація називає за ЗСО.
	const aliases = [...planName.matchAll(/\(([^)]+)\)/g)].map(m => m[1])
	const integrated = INTEGRATED_SUBJECTS.get(
		normalizeSubjectName(stripParenthetical(tariffName))
	)
	return Math.max(
		scoreAgainst(tariffName, planName),
		...aliases.map(alias => 0.95 * scoreAgainst(tariffName, alias)),
		integrated ? 0.95 * scoreAgainst(integrated, planName) : 0
	)
}

function scoreAgainst(tariffName: string, planName: string): number {
	const targetTokens = tokenize(normalizeSubjectName(planName))
	const target = targetTokens.map(t => t.text)
	const variants = [tariffName, stripParenthetical(tariffName)]
	let best = 0
	for (const [idx, variant] of variants.entries()) {
		// Варіант без дужок трохи менш надійний: дужки бувають змістовними.
		const penalty = idx === 0 ? 1 : 0.95
		const normalized = normalizeSubjectName(variant)
		const source = tokenize(normalized)
		if (source.length === 0) continue

		const plain = (tokens: string[]): string =>
			tokens.filter(t => !STOPWORDS.has(t)).join(' ')
		if (plain(source.map(t => t.text)) === plain(target)) {
			best = Math.max(best, penalty)
			continue
		}

		const ordered = orderedTokenScore(source, targetTokens)
		if (ordered > 0) {
			best = Math.max(best, 0.9 * ordered * penalty)
			continue
		}

		const dice = diceSimilarity(normalized, normalizeSubjectName(planName))
		if (dice >= FUZZY_THRESHOLD) best = Math.max(best, 0.6 * dice * penalty)
	}
	return best
}
