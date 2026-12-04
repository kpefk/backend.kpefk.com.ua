import { Module } from '@nestjs/common'

import { AttendanceModule } from '@/attendance/attendance.module'
import { GroupAccessService } from '@/group-leader/group-access.service'
import { GoogleClassroomClientModule } from '@/libs/google-classroom/google-classroom.module'
import { PrismaModule } from '@/prisma/prisma.module'
import { UserModule } from '@/user/user.module'

import { GoogleClassroomImportService } from './google-classroom-import.service'
import { GoogleClassroomController } from './google-classroom.controller'
import { GoogleClassroomService } from './google-classroom.service'

/**
 * Інтеграція з Google Classroom. Не плутати з `ClassroomModule` — це аудиторії.
 */
@Module({
	imports: [
		PrismaModule,
		UserModule,
		GoogleClassroomClientModule,
		AttendanceModule
	],
	controllers: [GoogleClassroomController],
	providers: [
		GoogleClassroomService,
		GoogleClassroomImportService,
		GroupAccessService
	]
})
export class GoogleClassroomModule {}
