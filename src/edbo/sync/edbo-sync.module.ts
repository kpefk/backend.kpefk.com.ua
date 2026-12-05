import { Module } from '@nestjs/common'

import { EdboModule } from '@/edbo/core/edbo.module'
import { GroupsModule } from '@/groups/groups.module'
import { PrismaModule } from '@/prisma/prisma.module'
import { UserModule } from '@/user/user.module'

import { EdboSyncController } from './edbo-sync.controller'
import { EdboSyncService } from './edbo-sync.service'
import { SyncStateService } from './sync-state.service'
import { TeacherEducationSyncService } from './teacher-education-sync.service'
import { TeacherSlugService } from './teacher-slug.service'
import { UniversityController } from './university.controller'

@Module({
	imports: [PrismaModule, EdboModule, UserModule, GroupsModule],
	controllers: [EdboSyncController, UniversityController],
	providers: [
		EdboSyncService,
		SyncStateService,
		TeacherEducationSyncService,
		TeacherSlugService
	],
	exports: [EdboSyncService, TeacherEducationSyncService, TeacherSlugService]
})
export class EdboSyncModule {}
