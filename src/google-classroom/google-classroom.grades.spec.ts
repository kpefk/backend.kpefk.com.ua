/**
 * Імпорт оцінок Classroom: переведення балів і попередній перегляд.
 *
 * Pure functions, no Prisma/DB required.
 * Run: bun run test -- google-classroom.grades.spec.ts
 */
import { AttendanceStatus } from '@prisma/client'

import { buildPreviewRows, convertPoints } from './google-classroom.grades'

describe('convertPoints', () => {
	it('12-бальна: пропорційно максимуму з округленням', () => {
		expect(convertPoints(100, 100, 12)).toBe(12)
		expect(convertPoints(50, 100, 12)).toBe(6)
		expect(convertPoints(7, 10, 12)).toBe(8) // 8.4
		expect(convertPoints(9, 12, 12)).toBe(9)
	})

	it('12-бальна: нуль балів — мінімум 1, понад максимум — 12', () => {
		expect(convertPoints(0, 100, 12)).toBe(1)
		expect(convertPoints(120, 100, 12)).toBe(12)
	})

	it('5-бальна: пороги 90/75/60 %', () => {
		expect(convertPoints(90, 100, 5)).toBe(5)
		expect(convertPoints(89, 100, 5)).toBe(4)
		expect(convertPoints(75, 100, 5)).toBe(4)
		expect(convertPoints(60, 100, 5)).toBe(3)
		expect(convertPoints(59, 100, 5)).toBe(2)
		expect(convertPoints(0, 100, 5)).toBe(2)
	})

	it('нульовий максимум не ділить на нуль', () => {
		expect(convertPoints(5, 0, 12)).toBe(1)
	})
})

describe('buildPreviewRows', () => {
	const base = {
		maxPoints: 10,
		gradeMax: 12,
		profiles: new Map([
			['u1', 'a@kpefk.com.ua'],
			['u2', 'B@kpefk.com.ua'],
			['u3', 'c@kpefk.com.ua'],
			['u9', 'stranger@kpefk.com.ua']
		])
	}

	it('зіставляє за поштою, позначає конфлікти й проблеми', () => {
		const rows = buildPreviewRows({
			...base,
			roster: [
				{ studentId: 's1', name: 'Андрієнко', email: 'A@kpefk.com.ua' },
				{ studentId: 's2', name: 'Бондар', email: 'b@kpefk.com.ua' },
				{ studentId: 's3', name: 'Coval', email: 'c@kpefk.com.ua' },
				{ studentId: 's4', name: 'Без пошти', email: null }
			],
			records: new Map([
				['s1', { status: AttendanceStatus.PRESENT, grade: null }],
				['s2', { status: AttendanceStatus.ABSENT, grade: 5 }],
				['s4', { status: AttendanceStatus.PRESENT, grade: null }]
			]),
			submissions: [
				{ userId: 'u1', assignedGrade: 10 },
				{ userId: 'u2', assignedGrade: 5 },
				{ userId: 'u3', assignedGrade: 8 },
				{ userId: 'u9', assignedGrade: 7 }
			]
		})

		expect(
			rows.map(r => [r.studentId, r.suggestedGrade, r.conflict, r.issue])
		).toEqual([
			['s1', 12, false, null],
			['s2', 6, true, null], // було 5, стане 6
			['s3', 10, false, 'NO_RECORD'],
			['s4', null, false, 'NOT_GRADED'],
			[null, null, false, 'NOT_IN_JOURNAL']
		])
	})

	it('та сама оцінка в клітинці — не конфлікт', () => {
		const [row] = buildPreviewRows({
			...base,
			roster: [{ studentId: 's1', name: 'А', email: 'a@kpefk.com.ua' }],
			records: new Map([
				['s1', { status: AttendanceStatus.PRESENT, grade: 12 }]
			]),
			submissions: [{ userId: 'u1', assignedGrade: 10 }]
		})
		expect(row?.conflict).toBe(false)
	})

	it('неоцінена здача стороннього студента не потрапляє в перегляд', () => {
		const rows = buildPreviewRows({
			...base,
			roster: [],
			records: new Map(),
			submissions: [{ userId: 'u9', assignedGrade: null }]
		})
		expect(rows).toEqual([])
	})
})
