import { Module } from '@nestjs/common'

import { EdboModule } from '@/edbo/core/edbo.module'
import { EdboSyncModule } from '@/edbo/sync/edbo-sync.module'
import { PrismaModule } from '@/prisma/prisma.module'
import { UserModule } from '@/user/user.module'

import { DiplomaAutofillService } from './diploma-autofill.service'
import { DiplomaContextService } from './diploma-context.service'
import { DiplomaEdboService } from './diploma-edbo.service'
import { DiplomaGeneratorService } from './diploma-generator.service'
import { DiplomaImportService } from './diploma-import.service'
import { DiplomaManualService } from './diploma-manual.service'
import { DiplomaReadinessService } from './diploma-readiness.service'
import { DiplomaTemplateController } from './diploma-template.controller'
import { DiplomaTemplateService } from './diploma-template.service'
import { DiplomaController } from './diploma.controller'
import { DiplomaService } from './diploma.service'

@Module({
	imports: [PrismaModule, UserModule, EdboModule, EdboSyncModule],
	controllers: [DiplomaController, DiplomaTemplateController],
	providers: [
		DiplomaImportService,
		DiplomaService,
		DiplomaEdboService,
		DiplomaContextService,
		DiplomaAutofillService,
		DiplomaReadinessService,
		DiplomaManualService,
		DiplomaGeneratorService,
		DiplomaTemplateService
	],
	exports: [DiplomaTemplateService, DiplomaGeneratorService]
})
export class DiplomaModule {}
