import {
	isTeacherPosition,
	planSlugAssignments,
	type SlugCandidateTeacher
} from './teacher-slug.service'

function t(
	id: string,
	lastName: string,
	firstName: string,
	middleName: string | null,
	slug: string | null = null,
	previousSlugs: string[] = []
): SlugCandidateTeacher {
	return {
		id,
		// Різні особи за замовчуванням; картки однієї особи — через card().
		personId: id.charCodeAt(0),
		positionName: 'Викладач',
		positionPluralityName: 'Основне місце роботи',
		lastName,
		firstName,
		middleName,
		slug,
		previousSlugs
	}
}

function card(
	id: string,
	personId: number,
	positionName: string | null,
	positionPluralityName: string,
	slug: string | null = null
): SlugCandidateTeacher {
	return {
		...t(id, 'Коваль', 'Ірина', 'Петрівна', slug),
		personId,
		positionName,
		positionPluralityName
	}
}

describe('planSlugAssignments', () => {
	it('assigns transliterated full-name slugs', () => {
		expect(
			planSlugAssignments([
				t('a', 'Хорунжий', 'Олександр', 'Володимирович')
			])
		).toEqual([
			{
				id: 'a',
				slug: 'khorunzhyi-oleksandr-volodymyrovych',
				previousSlugs: []
			}
		])
	})

	it('gives namesakes numeric suffixes in input order', () => {
		const result = planSlugAssignments([
			t('a', 'Коваль', 'Ірина', 'Петрівна'),
			t('b', 'Коваль', 'Ірина', 'Петрівна'),
			t('c', 'Коваль', 'Ірина', 'Петрівна')
		])
		expect(result.map(r => r.slug)).toEqual([
			'koval-iryna-petrivna',
			'koval-iryna-petrivna-2',
			'koval-iryna-petrivna-3'
		])
	})

	it('keeps existing slugs stable when a namesake appears later', () => {
		const result = planSlugAssignments([
			t('new', 'Коваль', 'Ірина', 'Петрівна'),
			t('old', 'Коваль', 'Ірина', 'Петрівна', 'koval-iryna-petrivna')
		])
		expect(result).toEqual([
			{ id: 'new', slug: 'koval-iryna-petrivna-2', previousSlugs: [] }
		])
	})

	it('moves the old slug to history on name change and never reuses it', () => {
		const result = planSlugAssignments([
			t('a', 'Мельник', 'Ірина', 'Петрівна', 'koval-iryna-petrivna'),
			t('b', 'Коваль', 'Ірина', 'Петрівна')
		])
		expect(result).toEqual([
			{
				id: 'a',
				slug: 'melnyk-iryna-petrivna',
				previousSlugs: ['koval-iryna-petrivna']
			},
			{ id: 'b', slug: 'koval-iryna-petrivna-2', previousSlugs: [] }
		])
	})

	it('lets a teacher take back their own previous slug', () => {
		const result = planSlugAssignments([
			t('a', 'Коваль', 'Ірина', 'Петрівна', 'melnyk-iryna-petrivna', [
				'koval-iryna-petrivna'
			])
		])
		expect(result).toEqual([
			{
				id: 'a',
				slug: 'koval-iryna-petrivna',
				previousSlugs: ['melnyk-iryna-petrivna']
			}
		])
	})

	it('does not treat a longer name as a suffix variant', () => {
		const result = planSlugAssignments([
			t('a', 'Коваль', 'Ірина', null, 'koval-iryna-petrivna')
		])
		expect(result[0]?.slug).toBe('koval-iryna')
	})

	it('gives a slug only to the teaching card of a person with an admin card', () => {
		const result = planSlugAssignments([
			card('admin', 7, null, 'Основне місце роботи'),
			card('teach', 7, 'Викладач', 'Суміщення')
		])
		expect(result).toEqual([
			{ id: 'teach', slug: 'koval-iryna-petrivna', previousSlugs: [] }
		])
	})

	it('prefers the main workplace when a person has two teaching cards', () => {
		const result = planSlugAssignments([
			card('extra', 7, 'Викладач', 'Сумісництво'),
			card('main', 7, 'Викладач', 'Основне місце роботи')
		])
		expect(result.map(r => r.id)).toEqual(['main'])
	})

	it('reserves the slug of a card that lost the teaching position', () => {
		const result = planSlugAssignments([
			card(
				'a',
				7,
				'Майстер виробничого навчання',
				'Основне місце роботи',
				'koval-iryna-petrivna'
			),
			card('b', 8, 'Викладач', 'Основне місце роботи')
		])
		expect(result).toEqual([
			{ id: 'a', slug: null, previousSlugs: ['koval-iryna-petrivna'] },
			{ id: 'b', slug: 'koval-iryna-petrivna-2', previousSlugs: [] }
		])
	})
})

describe('isTeacherPosition', () => {
	it.each([
		['Викладач', true],
		['викладач', true],
		['Старший викладач', true],
		['Викладач-методист', true],
		['Виклкдач', true],
		['Майстер виробничого навчання', false],
		['Заступник директора з адміністративно-господарської роботи', false],
		['Сестра медична', false],
		[null, false]
	])('%s → %s', (position, expected) => {
		expect(isTeacherPosition(position)).toBe(expected)
	})
})
