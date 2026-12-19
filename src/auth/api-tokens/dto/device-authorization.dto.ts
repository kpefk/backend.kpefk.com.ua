import { ApiProperty } from '@nestjs/swagger'
import { IsNotEmpty, IsString, MaxLength } from 'class-validator'

export class DeviceCodeRequestDto {
	@ApiProperty({
		description:
			'Назва застосунку — її побачить користувач на сторінці підтвердження',
		example: 'MCP навчальних планів (DESKTOP-4JMMOV6)'
	})
	@IsString()
	@IsNotEmpty()
	@MaxLength(120)
	clientName!: string
}

export class DeviceTokenRequestDto {
	@ApiProperty({
		description: 'device_code з відповіді POST /auth/device/code'
	})
	@IsString()
	@IsNotEmpty()
	@MaxLength(128)
	deviceCode!: string
}
