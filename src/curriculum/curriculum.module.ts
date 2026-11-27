import { Module } from '@nestjs/common'

import { PrismaModule } from '@/prisma/prisma.module'
import { UserModule } from '@/user/user.module'

import { CurriculaController } from './curricula/curricula.controller'
import { CurriculaService } from './curricula/curricula.service'
import { CurriculumVersionsController } from './curriculum-versions/curriculum-versions.controller'
import { CurriculumVersionsService } from './curriculum-versions/curriculum-versions.service'
import { EducationalProgramsController } from './educational-programs/educational-programs.controller'
import { EducationalProgramsService } from './educational-programs/educational-programs.service'
import { GroupAssignmentsController } from './group-assignments/group-assignments.controller'
import { GroupAssignmentsService } from './group-assignments/group-assignments.service'
import { CurriculumImportController } from './import/curriculum-import.controller'
import { CurriculumImportService } from './import/curriculum-import.service'
import { IndividualPlansController } from './individual-plans/individual-plans.controller'
import { IndividualPlansService } from './individual-plans/individual-plans.service'
import { SpecialtiesController } from './specialties/specialties.controller'
import { SpecialtiesService } from './specialties/specialties.service'
import { DiplomaSupervisionService } from './teacher-load/diploma-supervision.service'
import { TeacherLoadImportController } from './teacher-load/import/teacher-load-import.controller'
import { TeacherLoadImportService } from './teacher-load/import/teacher-load-import.service'
import { SubjectAssignmentsService } from './teacher-load/subject-assignments.service'
import { TeacherLoadController } from './teacher-load/teacher-load.controller'
import { TeacherLoadService } from './teacher-load/teacher-load.service'
import { WorkingComponentTermsController } from './working-curricula/working-component-terms.controller'
import { WorkingCurriculaController } from './working-curricula/working-curricula.controller'
import { WorkingCurriculaService } from './working-curricula/working-curricula.service'

@Module({
	imports: [PrismaModule, UserModule],
	controllers: [
		SpecialtiesController,
		EducationalProgramsController,
		CurriculaController,
		CurriculumImportController,
		CurriculumVersionsController,
		GroupAssignmentsController,
		IndividualPlansController,
		WorkingCurriculaController,
		WorkingComponentTermsController,
		TeacherLoadController,
		TeacherLoadImportController
	],
	providers: [
		SpecialtiesService,
		EducationalProgramsService,
		CurriculaService,
		CurriculumImportService,
		CurriculumVersionsService,
		GroupAssignmentsService,
		IndividualPlansService,
		WorkingCurriculaService,
		TeacherLoadService,
		SubjectAssignmentsService,
		DiplomaSupervisionService,
		TeacherLoadImportService
	],
	exports: [
		SpecialtiesService,
		EducationalProgramsService,
		CurriculaService,
		CurriculumVersionsService,
		GroupAssignmentsService,
		WorkingCurriculaService,
		TeacherLoadService,
		SubjectAssignmentsService,
		DiplomaSupervisionService
	]
})
export class CurriculumModule {}
