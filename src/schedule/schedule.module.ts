import { Module } from '@nestjs/common'

import { PrismaModule } from '@/prisma/prisma.module'
import { UserModule } from '@/user/user.module'

import { ScheduleAuditService } from './schedule-audit.service'
import { ScheduleExportService } from './schedule-export.service'
import { ScheduleGeneratorService } from './schedule-generator.service'
import { ScheduleMeService } from './schedule-me.service'
import { SchedulePracticeService } from './schedule-practice.service'
import { ScheduleSettingsService } from './schedule-settings.service'
import { ScheduleSubstitutionService } from './schedule-substitution.service'
import { ScheduleController } from './schedule.controller'
import { ScheduleService } from './schedule.service'

@Module({
	imports: [PrismaModule, UserModule],
	controllers: [ScheduleController],
	providers: [
		ScheduleService,
		ScheduleGeneratorService,
		ScheduleSettingsService,
		ScheduleSubstitutionService,
		ScheduleExportService,
		SchedulePracticeService,
		ScheduleAuditService,
		ScheduleMeService
	],
	exports: [ScheduleService]
})
export class ScheduleModule {}
