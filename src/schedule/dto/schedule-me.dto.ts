import { ApiProperty } from '@nestjs/swagger'
import { LessonType, SubstitutionType } from '@prisma/client'
import { Matches } from 'class-validator'

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/

export class MyScheduleQueryDto {
	@ApiProperty({ example: '2026-12-07' })
	@Matches(DATE_REGEX, { message: 'from має бути датою YYYY-MM-DD.' })
	from!: string

	@ApiProperty({
		example: '2026-12-13',
		description: 'Включно; не більше 31 дня від from'
	})
	@Matches(DATE_REGEX, { message: 'to має бути датою YYYY-MM-DD.' })
	to!: string
}

export class MyTeacherRefDto {
	@ApiProperty() id!: string
	@ApiProperty({ example: 'Ткачук М. І.' }) shortName!: string
}

export class MyClassroomRefDto {
	@ApiProperty() id!: string
	@ApiProperty({ example: '214' }) number!: string
	@ApiProperty() name!: string
}

/** Стан заняття «до» або «після» зміни. */
export class MyLessonStateDto {
	@ApiProperty({ example: '2026-12-09' }) date!: string
	@ApiProperty() slotNumber!: number
	@ApiProperty({ type: MyTeacherRefDto, nullable: true })
	teacher!: MyTeacherRefDto | null
	@ApiProperty({ type: MyClassroomRefDto, nullable: true })
	classroom!: MyClassroomRefDto | null
}

export class MyLessonChangeDto {
	@ApiProperty({ enum: SubstitutionType }) type!: SubstitutionType
	@ApiProperty({ type: MyLessonStateDto }) before!: MyLessonStateDto
	@ApiProperty({
		type: MyLessonStateDto,
		nullable: true,
		description: 'null для CANCELLED'
	})
	after!: MyLessonStateDto | null
	@ApiProperty({ nullable: true, type: String }) reason!: string | null
}

export const MY_LESSON_STATUSES = ['SCHEDULED', 'CANCELLED', 'MOVED'] as const
export type MyLessonStatus = (typeof MY_LESSON_STATUSES)[number]

export class MyLessonDto {
	@ApiProperty() entryId!: string
	@ApiProperty({ example: '2026-12-09' }) date!: string
	@ApiProperty() slotNumber!: number
	@ApiProperty({ nullable: true, type: String, example: '10:00' })
	startsAt!: string | null
	@ApiProperty({ nullable: true, type: String, example: '11:20' })
	endsAt!: string | null
	@ApiProperty() subjectName!: string
	@ApiProperty({ nullable: true, type: String }) componentCode!: string | null
	@ApiProperty({ enum: LessonType }) lessonType!: LessonType
	@ApiProperty() groupId!: string
	@ApiProperty() groupName!: string
	@ApiProperty({ nullable: true, type: Number }) subgroupNumber!:
		number | null
	@ApiProperty({ type: MyTeacherRefDto, nullable: true })
	teacher!: MyTeacherRefDto | null
	@ApiProperty({ type: MyClassroomRefDto, nullable: true })
	classroom!: MyClassroomRefDto | null
	@ApiProperty({ nullable: true, type: String }) onlineUrl!: string | null
	@ApiProperty({
		enum: MY_LESSON_STATUSES,
		description:
			'SCHEDULED — відбудеться (можливо зі зміною); CANCELLED — скасовано; MOVED — перенесено з цієї дати/пари (див. change.after)'
	})
	status!: MyLessonStatus
	@ApiProperty({ type: MyLessonChangeDto, nullable: true })
	change!: MyLessonChangeDto | null
	@ApiProperty({ description: 'Поточний викладач веде як заміняючий' })
	isSubstitute!: boolean
}

export class MyScheduleDayDto {
	@ApiProperty({ example: '2026-12-09' }) date!: string
	@ApiProperty({ description: '1 = Пн … 7 = Нд' }) dayOfWeek!: number
	@ApiProperty({ type: [MyLessonDto] }) lessons!: MyLessonDto[]
}

export class MyScheduleDto {
	@ApiProperty() from!: string
	@ApiProperty() to!: string
	@ApiProperty({ type: [MyScheduleDayDto] }) days!: MyScheduleDayDto[]
}
