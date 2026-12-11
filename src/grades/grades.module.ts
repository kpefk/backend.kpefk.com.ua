import { Module } from '@nestjs/common'

import { AttendanceModule } from '@/attendance/attendance.module'
import { PrismaModule } from '@/prisma/prisma.module'
import { UserModule } from '@/user/user.module'

import { AcademicCertificatesController } from './academic-certificates/academic-certificates.controller'
import { AcademicCertificatesService } from './academic-certificates/academic-certificates.service'
import { GradeScaleService } from './grade-scale.service'
import { GradeWeightSettingsService } from './grade-weight-settings.service'
import { GradesController } from './grades.controller'
import { GradesService } from './grades.service'
import { VidomistService } from './vidomist.service'

@Module({
	imports: [PrismaModule, UserModule, AttendanceModule],
	controllers: [GradesController, AcademicCertificatesController],
	providers: [
		GradesService,
		GradeScaleService,
		VidomistService,
		GradeWeightSettingsService,
		AcademicCertificatesService
	],
	exports: [GradeScaleService, GradesService]
})
export class GradesModule {}
