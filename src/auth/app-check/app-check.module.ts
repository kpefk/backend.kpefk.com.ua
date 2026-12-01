import { Module } from '@nestjs/common'
import { ConfigModule } from '@nestjs/config'

import { AppCheckVerifier } from './app-check.verifier'

@Module({
	imports: [ConfigModule],
	providers: [AppCheckVerifier],
	exports: [AppCheckVerifier]
})
export class AppCheckModule {}
