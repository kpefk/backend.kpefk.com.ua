/**
 * Розбір назв академічних груп.
 *
 * У системі співіснують два формати:
 *   — новий:   `ГМ-11` — перша цифра після дефіса це курс (`ГМ-11` → `ГМ-21` → `ГМ-31`);
 *   — старий:  `119-Д` — перша цифра це курс (`119-Д` → `219-Д` → `319-Д`),
 *              наприкінці суфікс форми навчання `Д` (денна) або `З` (заочна).
 *
 * Крайній випадок: адміністратор ЄДЕБО при переведенні на наступний курс може
 * забути дописати суфікс — у реєстрі зʼявляється `219` замість `219-Д`.
 * Такі назви треба зіставити з наявною групою, а не плодити дублікати.
 */

/** Суфікс форми навчання у старому форматі назви. */
export type EducationFormSuffix = 'Д' | 'З'

const EDUCATION_FORM_SUFFIXES: readonly EducationFormSuffix[] = ['Д', 'З']

export type GroupNameFormat = 'new' | 'legacy'

export interface ParsedGroupName {
	format: GroupNameFormat
	/** Курс — перша цифра числової частини назви. */
	course: number
	/**
	 * Незмінна частина назви, за якою групи різних курсів вважаються «тією самою»:
	 * для `ГМ-11` це `ГМ-1`, для `119-Д` це `19`.
	 */
	base: string
	/** `null` для нового формату і для старого з пропущеним суфіксом. */
	suffix: EducationFormSuffix | null
}

/** `ГМ-11` — літерний префікс, далі курс і решта номера. Суфікса форми тут немає. */
const NEW_FORMAT = /^(\D+)-(\d)(\d*)$/u

/** `119-Д`, `219` — курс, решта номера, опційний суфікс форми навчання. */
const LEGACY_FORMAT = /^(\d)(\d+)(?:-([ДЗ]))?$/u

/**
 * Розбирає назву групи. Повертає `null`, якщо назва не підходить під жоден формат —
 * тоді з нею нічого не робимо і використовуємо як є.
 */
export function parseGroupName(name: string): ParsedGroupName | null {
	const trimmed = name.trim()

	const newFormat = NEW_FORMAT.exec(trimmed)
	if (newFormat) {
		const [, prefix, course, rest] = newFormat
		return {
			format: 'new',
			course: Number(course),
			base: `${prefix}-${rest}`,
			suffix: null
		}
	}

	const legacy = LEGACY_FORMAT.exec(trimmed)
	if (legacy) {
		const [, course, rest, suffix] = legacy
		return {
			format: 'legacy',
			course: Number(course),
			base: rest,
			suffix: (suffix as EducationFormSuffix | undefined) ?? null
		}
	}

	return null
}

/**
 * Відновлює пропущений суфікс зі старої групи студента: `119-Д` + `219` → `219-Д`.
 *
 * База має збігатися — інакше це не переведення на курс, а перехід в іншу групу,
 * і форма навчання старої групи нічого не говорить про нову.
 *
 * @param rawName — назва групи як її віддав ЄДЕБО
 * @param previousName — назва групи, у якій студент був до цієї синхронізації
 * @returns канонічну назву або `rawName` без змін
 */
export function restoreSuffixFromPreviousGroup(
	rawName: string,
	previousName: string | null
): string {
	const trimmed = rawName.trim()
	const parsed = parseGroupName(trimmed)

	if (!parsed || parsed.format !== 'legacy' || parsed.suffix !== null) {
		return trimmed
	}

	const previous = previousName ? parseGroupName(previousName) : null
	if (
		previous?.format !== 'legacy' ||
		previous.suffix === null ||
		previous.base !== parsed.base
	) {
		return trimmed
	}

	return `${trimmed}-${previous.suffix}`
}

/**
 * Відновлює пропущений суфікс пошуком серед відомих назв груп: якщо існує
 * рівно один кандидат (`219-Д` або `219-З`) — це шукана група.
 *
 * Якщо є обидва — зіставлення неоднозначне, назву лишаємо як є,
 * щоб не приписати студента заочникам замість денників.
 *
 * @param rawName — назва групи як її віддав ЄДЕБО
 * @param knownNames — назви груп, відомі системі
 * @returns канонічну назву або `rawName` без змін
 */
export function restoreSuffixFromKnownGroups(
	rawName: string,
	knownNames: ReadonlySet<string>
): string {
	const trimmed = rawName.trim()
	const parsed = parseGroupName(trimmed)

	if (!parsed || parsed.format !== 'legacy' || parsed.suffix !== null) {
		return trimmed
	}

	const candidates = EDUCATION_FORM_SUFFIXES.filter(suffix =>
		knownNames.has(`${trimmed}-${suffix}`)
	)

	return candidates.length === 1 ? `${trimmed}-${candidates[0]}` : trimmed
}
