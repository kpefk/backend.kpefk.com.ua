import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common'
import { Prisma } from '@prisma/client'

import { slugifyUk } from '@/libs/common/utils/transliterate.util'
import { PrismaService } from '@/prisma/prisma.service'

export interface SlugCandidateTeacher {
	id: string
	personId: number
	positionName: string | null
	positionPluralityName: string | null
	lastName: string
	firstName: string
	middleName: string | null
	slug: string | null
	previousSlugs: string[]
}

export interface SlugAssignment {
	id: string
	/** null — картка без профілю (не викладацька посада або дубль особи). */
	slug: string | null
	previousSlugs: string[]
}

/**
 * Профіль має лише картка з посадою викладача («викладач», «старший
 * викладач», «викладач-методист»). Перевіряємо слово на «викл», бо в ЄДЕБО
 * трапляються опечатки («Виклкдач»).
 */
export function isTeacherPosition(positionName: string | null): boolean {
	return !!positionName && /(^|[\s-])викл/iu.test(positionName.trim())
}

/**
 * Одна людина може мати кілька карток ЄДЕБО (адміністративна посада +
 * викладацька за суміщенням). Профіль — одна викладацька картка на особу:
 * основне місце роботи, інакше перша за порядком.
 */
export function pickProfileCards(
	teachers: readonly SlugCandidateTeacher[]
): Set<string> {
	const byPerson = new Map<number, SlugCandidateTeacher>()
	for (const t of teachers) {
		if (!isTeacherPosition(t.positionName)) continue
		const current = byPerson.get(t.personId)
		const isMain = /основн/i.test(t.positionPluralityName ?? '')
		const currentIsMain = /основн/i.test(
			current?.positionPluralityName ?? ''
		)
		if (!current || (isMain && !currentIsMain)) byPerson.set(t.personId, t)
	}
	return new Set([...byPerson.values()].map(t => t.id))
}

const FALLBACK_BASE = 'vykladach'

/** Чи slug ще відповідає ПІБ: `base` або `base-<n>` (суфікс дубліката). */
function matchesBase(slug: string, base: string): boolean {
	if (slug === base) return true
	const suffix = slug.startsWith(`${base}-`)
		? slug.slice(base.length + 1)
		: ''
	return /^[0-9]+$/.test(suffix)
}

/**
 * Обчислює, кому який slug призначити (чиста функція — для тестів).
 *
 * - Slug отримують лише картки з профілем (pickProfileCards).
 * - Наявний slug, що відповідає ПІБ, не змінюється: посилання стабільні,
 *   навіть якщо згодом з'явиться повний тезка.
 * - Дублікати: перший у порядку `teachers` отримує чистий slug, наступні —
 *   `-2`, `-3`… Тому викликач подає працюючих і давніших першими.
 * - Зміна ПІБ: новий slug, старий іде в previousSlugs і далі веде на профіль.
 *   Чужі поточні й попередні slug ніколи не видаються іншому викладачу.
 */
export function planSlugAssignments(
	teachers: readonly SlugCandidateTeacher[]
): SlugAssignment[] {
	const takenBy = new Map<string, string>()
	for (const t of teachers) {
		if (t.slug) takenBy.set(t.slug, t.id)
		for (const old of t.previousSlugs) takenBy.set(old, t.id)
	}

	const profileCards = pickProfileCards(teachers)
	const assignments: SlugAssignment[] = []
	for (const t of teachers) {
		if (!profileCards.has(t.id)) {
			// Картка втратила право на профіль: slug лишається зарезервованим.
			if (t.slug) {
				assignments.push({
					id: t.id,
					slug: null,
					previousSlugs: [...t.previousSlugs, t.slug]
				})
			}
			continue
		}
		const base =
			slugifyUk(t.lastName, t.firstName, t.middleName) || FALLBACK_BASE
		if (t.slug && matchesBase(t.slug, base)) continue

		let slug = base
		for (let n = 2; (takenBy.get(slug) ?? t.id) !== t.id; n++) {
			slug = `${base}-${n}`
		}

		const previousSlugs = [
			...t.previousSlugs.filter(old => old !== slug),
			...(t.slug && t.slug !== slug ? [t.slug] : [])
		]
		takenBy.set(slug, t.id)
		assignments.push({ id: t.id, slug, previousSlugs })
	}
	return assignments
}

/** Slug публічних профілів викладачів (/teachers/<slug>). */
@Injectable()
export class TeacherSlugService implements OnApplicationBootstrap {
	private readonly logger = new Logger(TeacherSlugService.name)

	public constructor(private readonly prisma: PrismaService) {}

	/** Разове заповнення для наявних викладачів і нових, якщо синк ще не йшов. */
	public onApplicationBootstrap(): void {
		void this.assignSlugs().catch((error: unknown) =>
			this.logger.error(
				`Не вдалося призначити slug викладачам: ${String(error)}`
			)
		)
	}

	/** Призначає slug тим, у кого його немає або кому змінили ПІБ. */
	public async assignSlugs(): Promise<number> {
		const teachers = await this.prisma.teacher.findMany({
			select: {
				id: true,
				personId: true,
				positionName: true,
				positionPluralityName: true,
				lastName: true,
				firstName: true,
				middleName: true,
				slug: true,
				previousSlugs: true
			},
			// Чистий slug при першому заповненні дістається працюючому й давнішому.
			orderBy: [
				{ isActive: 'desc' },
				{ dateRecruit: { sort: 'asc', nulls: 'last' } },
				{ createdAt: 'asc' }
			]
		})

		const assignments = planSlugAssignments(teachers)
		let applied = 0
		for (const a of assignments) {
			try {
				await this.prisma.teacher.update({
					where: { id: a.id },
					data: { slug: a.slug, previousSlugs: a.previousSlugs }
				})
				applied++
			} catch (error) {
				// Гонка з паралельним викликом: наступний запуск розбереться.
				if (
					error instanceof Prisma.PrismaClientKnownRequestError &&
					error.code === 'P2002'
				) {
					this.logger.warn(
						`Slug «${a.slug}» уже зайнятий — пропускаю`
					)
					continue
				}
				throw error
			}
		}
		if (applied > 0) this.logger.log(`Призначено slug: ${applied}`)
		return applied
	}

	/**
	 * Teacher.id картки з профілем за UUID, поточним або попереднім slug.
	 * UUID картки без профілю (адміністративна посада) веде на викладацьку
	 * картку тієї ж особи, якщо вона є.
	 */
	public async resolveTeacherId(idOrSlug: string): Promise<string | null> {
		const found = await this.prisma.teacher.findFirst({
			where: {
				OR: [
					...(UUID_RE.test(idOrSlug) ? [{ id: idOrSlug }] : []),
					{ slug: idOrSlug },
					{ previousSlugs: { has: idOrSlug } }
				]
			},
			select: { id: true, slug: true, personId: true }
		})
		if (!found || found.slug) return found?.id ?? null
		const profileCard = await this.prisma.teacher.findFirst({
			where: { personId: found.personId, slug: { not: null } },
			select: { id: true }
		})
		return profileCard?.id ?? found.id
	}
}

const UUID_RE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
