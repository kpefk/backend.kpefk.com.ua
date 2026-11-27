import { Injectable, NotFoundException } from '@nestjs/common'
import type { WeekParity } from '@prisma/client'

import { effectiveSubjectName } from '@/curriculum/working-curricula/working-overrides'
import { PrismaService } from '@/prisma/prisma.service'

import type { SchedulePeriodDto } from './dto/schedule.dto'
import { mondayOf, toDateOnly } from './schedule-period'
import { findBlockingPractice, type PracticeWindow } from './schedule-practice'
import { bellForSlot, LESSON_TYPE_LABELS } from './schedule.constants'
import { ENTRY_INCLUDE, teacherShort } from './schedule.helpers'
import { ScheduleService } from './schedule.service'

/**
 * Експорт розкладу групи в iCalendar (.ics) (ТЗ §3.11).
 * Кожне заняття розгортається в RRULE у межах періоду дії розкладу.
 * Парність (чисельник/знаменник) кодуємо інтервалом 2 тижні.
 */
@Injectable()
export class ScheduleExportService {
	public constructor(
		private readonly prisma: PrismaService,
		private readonly scheduleService: ScheduleService
	) {}

	public async toIcs(
		groupId: string,
		academicYear: string,
		semesterNumber: number
	): Promise<{ filename: string; content: string }> {
		const schedule = await this.prisma.schedule.findUnique({
			where: {
				groupId_academicYear_semesterNumber: {
					groupId,
					academicYear,
					semesterNumber
				}
			},
			include: { group: true, entries: { include: ENTRY_INCLUDE } }
		})
		if (!schedule) throw new NotFoundException('Розклад не знайдено.')

		const period = (
			await this.scheduleService.resolvePeriods([schedule])
		).get(schedule.id) as SchedulePeriodDto
		const validFrom = this.localDate(period.validFrom)
		const validTo = this.localDate(period.validTo)
		// Тиждень, що містить validFrom, — перший (непарний).
		const startMonday = this.localDate(
			mondayOf(new Date(`${period.validFrom}T00:00:00Z`))
				.toISOString()
				.slice(0, 10)
		)

		const practices = await this.scheduleService.loadPracticeWindows(
			groupId,
			academicYear
		)

		const lines: string[] = [
			'BEGIN:VCALENDAR',
			'VERSION:2.0',
			'PRODID:-//MyKPEFK//Schedule//UK',
			'CALSCALE:GREGORIAN',
			`X-WR-CALNAME:Розклад ${this.escape(schedule.group.name)} ${academicYear}`
		]

		for (const e of schedule.entries) {
			// Час пари залежить від зміни групи (Фаза 6).
			const bell = bellForSlot(schedule.group.shift, e.slotNumber)
			if (!bell) continue

			// Суботня пара діє лише у свої дати: з dateFrom по dateTo (або до
			// кінця періоду), щотижня. Решта — тижневий шаблон за парністю.
			const saturday = e.dateFrom
				? {
						start: this.localDate(toDateOnly(e.dateFrom)),
						end: e.dateTo
							? this.localDate(toDateOnly(e.dateTo))
							: validTo
					}
				: null
			const { start, interval } = saturday
				? { start: saturday.start, interval: 1 }
				: this.recurrence(
						startMonday,
						validFrom,
						e.dayOfWeek,
						e.weekParity
					)
			const lastDay =
				saturday && saturday.end < validTo ? saturday.end : validTo
			if (start > lastDay) continue
			const entryUntil = `${this.icsDateTime(lastDay).slice(0, 8)}T235959`
			const dtStart = this.withTime(start, bell.start)
			const dtEnd = this.withTime(start, bell.end)
			const summaryParts = [
				effectiveSubjectName(
					e.curriculumComponentTerm.component.name,
					e.curriculumComponentTerm.workingTerms
				),
				`(${LESSON_TYPE_LABELS[e.lessonType] ?? e.lessonType})`
			]
			if (e.subgroupNumber !== null)
				summaryParts.push(`${e.subgroupNumber} підгр.`)

			const descParts: string[] = []
			if (e.teacher)
				descParts.push(`Викладач: ${teacherShort(e.teacher)}`)
			if (e.onlineUrl) descParts.push(`Онлайн: ${e.onlineUrl}`)

			lines.push(
				'BEGIN:VEVENT',
				`UID:${e.id}@my.kpefk.com.ua`,
				`DTSTAMP:${this.icsDateTime(new Date())}`,
				`DTSTART:${this.icsDateTime(dtStart)}`,
				`DTEND:${this.icsDateTime(dtEnd)}`,
				`RRULE:FREQ=WEEKLY;INTERVAL=${interval};UNTIL=${entryUntil}`,
				`SUMMARY:${this.escape(summaryParts.join(' '))}`
			)
			const exdates = this.practiceExdates(
				practices,
				start,
				lastDay,
				interval,
				e.slotNumber,
				bell.start
			)
			if (exdates.length > 0) lines.push(`EXDATE:${exdates.join(',')}`)
			if (descParts.length > 0) {
				lines.push(`DESCRIPTION:${this.escape(descParts.join('\\n'))}`)
			}
			if (e.classroom)
				lines.push(
					`LOCATION:${this.escape(`ауд. ${e.classroom.number}`)}`
				)
			lines.push('END:VEVENT')
		}

		lines.push('END:VCALENDAR')

		return {
			filename: `schedule-${schedule.group.name}-${academicYear}-sem${semesterNumber}.ics`,
			content: lines.join('\r\n')
		}
	}

	// ── Helpers ─────────────────────────────────────────────────────────────────

	/**
	 * Перша дата заняття та інтервал тижнів за парністю. Якщо період почався
	 * посеред тижня і цей день уже минув — перше заняття на наступному тижні
	 * тієї самої парності.
	 */
	private recurrence(
		startMonday: Date,
		validFrom: Date,
		dayOfWeek: number,
		parity: WeekParity
	): { start: Date; interval: number } {
		const firstWeekOffset = parity === 'EVEN' ? 1 : 0
		const interval = parity === 'EVERY' ? 1 : 2
		let start = this.addDays(
			startMonday,
			firstWeekOffset * 7 + (dayOfWeek - 1)
		)
		while (start < validFrom) start = this.addDays(start, interval * 7)
		return { start, interval }
	}

	/**
	 * Дати повторень, що припадають на практику групи: у ці дні заняття не
	 * проводяться, тож календар їх виключає (EXDATE).
	 */
	private practiceExdates(
		practices: readonly PracticeWindow[],
		start: Date,
		lastDay: Date,
		interval: number,
		slotNumber: number,
		bellStart: string
	): string[] {
		if (practices.length === 0) return []
		const result: string[] = []
		for (let d = start; d <= lastDay; d = this.addDays(d, interval * 7)) {
			const utc = new Date(
				Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())
			)
			if (findBlockingPractice(practices, utc, slotNumber)) {
				result.push(this.icsDateTime(this.withTime(d, bellStart)))
			}
		}
		return result
	}

	/** `YYYY-MM-DD` → локальна північ (ICS пишемо в локальному часі без TZ). */
	private localDate(value: string): Date {
		const [y, m, d] = value.split('-').map(Number)
		return new Date(y, m - 1, d)
	}

	private addDays(d: Date, days: number): Date {
		const r = new Date(d)
		r.setDate(r.getDate() + days)
		return r
	}

	private withTime(d: Date, hhmm: string): Date {
		const [h, m] = hhmm.split(':').map(Number)
		const r = new Date(d)
		r.setHours(h, m, 0, 0)
		return r
	}

	private icsDateTime(d: Date): string {
		const p = (n: number) => String(n).padStart(2, '0')
		return (
			`${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}` +
			`T${p(d.getHours())}${p(d.getMinutes())}00`
		)
	}

	private escape(s: string): string {
		return s.replace(/([,;\\])/g, '\\$1').replace(/\n/g, '\\n')
	}
}
