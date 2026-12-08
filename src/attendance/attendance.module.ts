import { Module } from '@nestjs/common'

import { GroupAccessService } from '@/group-leader/group-access.service'
import { PrismaModule } from '@/prisma/prisma.module'
import { UserModule } from '@/user/user.module'

import { AttendanceScheduleService } from './attendance-schedule.service'
import { AttendanceSummaryService } from './attendance-summary.service'
import { AttendanceController } from './attendance.controller'
import { AttendanceService } from './attendance.service'
import { JournalAccessService } from './journal-access.service'
import { JournalColumnsService } from './journal-columns.service'
import { JournalFinalsService } from './journal-finals.service'
import { JournalGridService } from './journal-grid.service'
import { JournalService } from './journal.service'
import { StudentJournalService } from './student-journal.service'

@Module({
	imports: [PrismaModule, UserModule],
	controllers: [AttendanceController],
	providers: [
		AttendanceService,
		AttendanceScheduleService,
		AttendanceSummaryService,
		JournalService,
		JournalGridService,
		JournalAccessService,
		JournalColumnsService,
		JournalFinalsService,
		StudentJournalService,
		GroupAccessService
	],
	exports: [
		AttendanceScheduleService,
		AttendanceSummaryService,
		JournalFinalsService,
		AttendanceService,
		JournalGridService
	]
})
export class AttendanceModule {}
