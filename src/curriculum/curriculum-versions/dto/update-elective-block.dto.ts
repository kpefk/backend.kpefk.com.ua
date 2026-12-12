import { PartialType } from '@nestjs/swagger'

import { CreateElectiveBlockDto } from './create-elective-block.dto'

export class UpdateElectiveBlockDto extends PartialType(
	CreateElectiveBlockDto
) {}
