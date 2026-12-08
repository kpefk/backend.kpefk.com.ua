import { ApiProperty } from '@nestjs/swagger'

export class PlatformVersionsDto {
	@ApiProperty({ example: '1.2.0' }) ios!: string
	@ApiProperty({ example: '1.2.0' }) android!: string
}

export class AppVersionDto {
	@ApiProperty({
		type: PlatformVersionsDto,
		description: 'Нижче цієї версії застосунок вимагає оновлення'
	})
	minSupported!: PlatformVersionsDto

	@ApiProperty({
		type: PlatformVersionsDto,
		description: 'Остання опублікована версія (м’яка підказка оновитись)'
	})
	latest!: PlatformVersionsDto
}
