import { Module } from '@nestjs/common'

import { GoogleWorkspaceModule } from '@/libs/google-workspace/google-workspace.module'
import { UserModule } from '@/user/user.module'

import { GroupsController } from './groups.controller'
import { GroupsService } from './groups.service'
import { StudentGroupHistoryService } from './student-group-history.service'

@Module({
	imports: [UserModule, GoogleWorkspaceModule],
	controllers: [GroupsController],
	providers: [GroupsService, StudentGroupHistoryService],
	exports: [GroupsService, StudentGroupHistoryService]
})
export class GroupsModule {}
