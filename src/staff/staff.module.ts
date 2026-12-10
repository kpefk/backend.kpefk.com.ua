import { Module } from '@nestjs/common'

import { EdboModule } from '@/edbo/core/edbo.module'
import { EdboSyncModule } from '@/edbo/sync/edbo-sync.module'
import { GoogleDriveModule } from '@/libs/google-drive/google-drive.module'
import { UserModule } from '@/user/user.module'

import { AttestationTrackerController } from './attestation-tracker.controller'
import { TeacherAttestationsController } from './attestations.controller'
import { AttestationsService } from './attestations.service'
import { TeacherProfileController } from './profile/teacher-profile.controller'
import { TeacherProfileService } from './profile/teacher-profile.service'
import { QualificationUpgradesEdboService } from './qualification-upgrades-edbo.service'
import { QualificationUpgradesController } from './qualification-upgrades.controller'
import { QualificationUpgradesService } from './qualification-upgrades.service'
import { StaffController } from './staff.controller'
import { StaffService } from './staff.service'

// UserModule is imported so that AuthGuard (used by @Authorization())
// can resolve its UserService dependency within this module context.
// PrismaService is @Global() — no import needed.
@Module({
	imports: [UserModule, GoogleDriveModule, EdboModule, EdboSyncModule],
	controllers: [
		StaffController,
		QualificationUpgradesController,
		TeacherAttestationsController,
		AttestationTrackerController,
		TeacherProfileController
	],
	providers: [
		StaffService,
		QualificationUpgradesService,
		QualificationUpgradesEdboService,
		AttestationsService,
		TeacherProfileService
	],
	exports: [StaffService, QualificationUpgradesService]
})
export class StaffModule {}
