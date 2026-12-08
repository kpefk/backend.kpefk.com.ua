import {
	formatDateLabel,
	type LessonChangeText,
	substitutionAssignedText,
	substitutionRemovedText,
	substitutionText
} from './notification-texts'

const TODAY = '2026-12-08'

function change(o: Partial<LessonChangeText> = {}): LessonChangeText {
	return {
		type: 'ROOM_CHANGE',
		date: '2026-12-09',
		today: TODAY,
		subjectName: 'Програмування',
		slotNumber: 2,
		groupName: 'КН-22',
		originalTeacher: 'Ткачук М. І.',
		replacementTeacher: null,
		originalRoom: '214',
		replacementRoom: '305',
		movedTo: null,
		reason: null,
		...o
	}
}

describe('notification-texts', () => {
	it('formatDateLabel: сьогодні / завтра / день тижня з датою', () => {
		expect(formatDateLabel(TODAY, TODAY)).toBe('сьогодні')
		expect(formatDateLabel('2026-12-09', TODAY)).toBe('завтра')
		expect(formatDateLabel('2026-12-16', TODAY)).toBe('Ср, 16 грудня')
	})

	it('інша аудиторія', () => {
		expect(substitutionText(change())).toEqual({
			title: 'Інша аудиторія · завтра, 2 пара',
			body: 'Програмування: ауд. 214 → ауд. 305'
		})
	})

	it('скасування з причиною', () => {
		expect(
			substitutionText(
				change({
					type: 'CANCELLED',
					date: '2026-12-16',
					slotNumber: 3,
					subjectName: 'Англійська мова',
					reason: 'хвороба викладача'
				})
			)
		).toEqual({
			title: 'Пару скасовано · Ср, 16 грудня, 3 пара',
			body: 'Англійська мова. Причина: хвороба викладача'
		})
	})

	it('призначення на заміну', () => {
		expect(
			substitutionAssignedText(
				change({
					type: 'TEACHER_CHANGE',
					slotNumber: 3,
					subjectName: 'Фізика',
					originalRoom: '210',
					replacementRoom: null,
					replacementTeacher: 'Петренко О. В.'
				})
			)
		).toEqual({
			title: 'Вас призначено на заміну',
			body: 'Завтра, 3 пара: Фізика · КН-22 · ауд. 210. Замість: Ткачук М. І.'
		})
	})

	it('перенесення вказує нову дату й пару', () => {
		const text = substitutionText(
			change({
				type: 'MOVED',
				movedTo: { date: '2026-12-10', slotNumber: 4 }
			})
		)
		expect(text.body).toBe('Програмування → Чт, 10 грудня, 4 пара')
	})

	it('скасування зміни для заміняючого', () => {
		expect(
			substitutionRemovedText(
				change({ type: 'TEACHER_CHANGE' }),
				'replacement'
			).title
		).toBe('Заміну скасовано')
	})
})
