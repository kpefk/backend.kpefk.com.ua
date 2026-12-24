import {
	birthdayRange,
	calendarDate,
	type DiplomaIdentity,
	matchByCode,
	matchByName
} from './diploma-student-match'

const diploma: DiplomaIdentity = {
	id: 'd1',
	edeboPersonCode: 'AB-1',
	personEducationId: 10,
	lastNameUk: "Зразков'як",
	firstNameUk: 'Марія',
	birthday: new Date('2007-06-13')
}
const student = (educationId: number, personCodeU: string, personFIO = '') => ({
	educationId,
	personCodeU,
	personFIO
})

describe('matchByCode', () => {
	it('код картки навчання важливіший за код особи', () => {
		const students = [student(20, 'ab-1'), student(10, 'ab-1')]
		expect(matchByCode(diploma, students)?.educationId).toBe(10)
	})

	it('за кодом особи бере найновішу картку, регістр не важливий', () => {
		const students = [student(20, 'ab-1'), student(30, 'ab-1')]
		expect(matchByCode(diploma, students)?.educationId).toBe(30)
	})

	it('без кодів у файлі нікого не знаходить', () => {
		const noCodes = {
			...diploma,
			edeboPersonCode: null,
			personEducationId: null
		}
		expect(matchByCode(noCodes, [student(20, 'ab-1')])).toBeNull()
	})
})

describe('matchByName', () => {
	it('порівнює без по батькові, регістру й виду апострофа', () => {
		const students = [student(1, 'x', 'ЗРАЗКОВ’ЯК  Марія Іванівна')]
		expect(matchByName(diploma, students)?.educationId).toBe(1)
	})

	it('не плутає схожі імена й не вгадує між двома особами', () => {
		expect(
			matchByName(diploma, [
				student(1, 'x', "Зразков'як Маріяна Іванівна")
			])
		).toBeNull()
		expect(
			matchByName(diploma, [
				student(1, 'x', "Зразков'як Марія Іванівна"),
				student(2, 'y', "Зразков'як Марія Петрівна")
			])
		).toBeNull()
	})
})

describe('дати картки', () => {
	it('дата із зоною лишається тим самим календарним днем', () => {
		expect(calendarDate(new Date('2024-09-01T00:00:00+03:00'))).toEqual(
			new Date('2024-09-01')
		)
		expect(calendarDate(new Date('2024-09-01'))).toEqual(
			new Date('2024-09-01')
		)
		expect(calendarDate(null)).toBeNull()
	})

	it('дата народження знаходиться за будь-якого зсуву зони', () => {
		const { gte, lte } = birthdayRange(new Date('2007-06-13'))
		for (const raw of ['2007-06-13T00:00:00+03:00', '2007-06-13']) {
			const at = new Date(raw)
			expect(at >= gte && at <= lte).toBe(true)
		}
	})
})
