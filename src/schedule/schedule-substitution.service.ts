import {
	BadRequestException,
	Injectable,
	NotFoundException
} from '@nestjs/common'
import { EventEmitter2 } from '@nestjs/event-emitter'
import { type ScheduleSubstitution, SubstitutionType } from '@prisma/client'

import {
	NotificationEvents,
	type SubstitutionRemovedEvent,
	type SubstitutionSnapshot,
	type SubstitutionUpsertedEvent
} from '@/notifications/notification.events'
import { PrismaService } from '@/prisma/prisma.service'

import type { CreateSubstitutionDto } from './dto/schedule.dto'
import { toDateOnly } from './schedule-period'
import { ScheduleService } from './schedule.service'

/**
 * Оперативні заміни/перенесення/скасування занять на конкретну дату
 * без зміни базового тижневого шаблону (ТЗ §3.8, §7.3).
 *
 * Після запису емітить доменну подію — хто й що отримає, вирішує модуль
 * сповіщень; логіки сповіщень тут немає.
 */
@Injectable()
export class ScheduleSubstitutionService {
	public constructor(
		private readonly prisma: PrismaService,
		private readonly scheduleService: ScheduleService,
		private readonly events: EventEmitter2
	) {}

	/** Створює (або оновлює — upsert по entryId+date) заміну й повертає розклад. */
	public async upsert(dto: CreateSubstitutionDto, userId?: string) {
		const entry = await this.prisma.scheduleEntry.findUnique({
			where: { id: dto.entryId },
			select: { id: true, scheduleId: true }
		})
		if (!entry) throw new NotFoundException('Заняття не знайдено.')

		if (dto.type === SubstitutionType.MOVED && dto.newDayOfWeek == null) {
			throw new BadRequestException(
				'Для перенесення вкажіть новий день (newDayOfWeek).'
			)
		}
		if (
			dto.type === SubstitutionType.TEACHER_CHANGE &&
			dto.replacementTeacherId == null
		) {
			throw new BadRequestException(
				'Для заміни викладача вкажіть replacementTeacherId.'
			)
		}
		if (
			dto.type === SubstitutionType.ROOM_CHANGE &&
			dto.replacementClassroomId == null
		) {
			throw new BadRequestException(
				'Для заміни аудиторії вкажіть replacementClassroomId.'
			)
		}

		const date = new Date(dto.date)
		const data = {
			type: dto.type,
			newDayOfWeek: dto.newDayOfWeek ?? null,
			newSlotNumber: dto.newSlotNumber ?? null,
			replacementTeacherId: dto.replacementTeacherId ?? null,
			replacementClassroomId: dto.replacementClassroomId ?? null,
			reason: dto.reason ?? null,
			createdById: userId ?? null
		}

		const where = { entryId_date: { entryId: dto.entryId, date } }
		// Попередня заміна на цю дату — щоб сповістити знятого заміняючого.
		const previous = await this.prisma.scheduleSubstitution.findUnique({
			where
		})
		const saved = await this.prisma.scheduleSubstitution.upsert({
			where,
			create: { entryId: dto.entryId, date, ...data },
			update: data
		})

		this.events.emit(NotificationEvents.SUBSTITUTION_UPSERTED, {
			current: toSubstitutionSnapshot(saved),
			previous: previous ? toSubstitutionSnapshot(previous) : null,
			actorUserId: userId ?? null
		} satisfies SubstitutionUpsertedEvent)

		return this.scheduleService.toScheduleDto(entry.scheduleId)
	}

	public async remove(id: string, userId?: string) {
		const sub = await this.prisma.scheduleSubstitution.findUnique({
			where: { id },
			include: { entry: { select: { scheduleId: true } } }
		})
		if (!sub) throw new NotFoundException('Заміну не знайдено.')

		await this.prisma.scheduleSubstitution.delete({ where: { id } })

		// Рядка вже немає — у подію йде повний знімок.
		this.events.emit(NotificationEvents.SUBSTITUTION_REMOVED, {
			removed: toSubstitutionSnapshot(sub),
			actorUserId: userId ?? null
		} satisfies SubstitutionRemovedEvent)

		return this.scheduleService.toScheduleDto(sub.entry.scheduleId)
	}
}

function toSubstitutionSnapshot(
	sub: ScheduleSubstitution
): SubstitutionSnapshot {
	return {
		entryId: sub.entryId,
		date: toDateOnly(sub.date),
		type: sub.type,
		newDayOfWeek: sub.newDayOfWeek,
		newSlotNumber: sub.newSlotNumber,
		replacementTeacherId: sub.replacementTeacherId,
		replacementClassroomId: sub.replacementClassroomId,
		reason: sub.reason
	}
}
