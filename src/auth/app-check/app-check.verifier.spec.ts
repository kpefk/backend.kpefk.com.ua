import type { ConfigService } from '@nestjs/config'
import type { Request } from 'express'
import {
	generateKeyPairSync,
	type KeyObject,
	sign,
	type webcrypto
} from 'node:crypto'

import { APP_CHECK_HEADER, AppCheckVerifier } from './app-check.verifier'

const PROJECT = '123456789012'
const APP_ID = '1:123456789012:android:abc123'
const KID = 'test-kid'

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
	modulusLength: 2048
})
const { privateKey: foreignKey } = generateKeyPairSync('rsa', {
	modulusLength: 2048
})

type Jwks = {
	keys: Array<webcrypto.JsonWebKey & { kid?: string }>
	maxAgeMs: number
}

class TestVerifier extends AppCheckVerifier {
	public fetches = 0
	public constructor(
		config: ConfigService,
		private readonly keys: Jwks['keys']
	) {
		super(config)
	}

	protected override fetchJwks(): Promise<Jwks> {
		this.fetches++
		return Promise.resolve({ keys: this.keys, maxAgeMs: 60_000 })
	}
}

const encode = (value: object): string =>
	Buffer.from(JSON.stringify(value)).toString('base64url')

function token(
	claims: Record<string, unknown> = {},
	options: { key?: KeyObject; header?: Record<string, unknown> } = {}
): string {
	const now = Math.floor(Date.now() / 1000)
	const header = encode({
		alg: 'RS256',
		typ: 'JWT',
		kid: KID,
		...options.header
	})
	const payload = encode({
		iss: `https://firebaseappcheck.googleapis.com/${PROJECT}`,
		aud: [`projects/${PROJECT}`, 'projects/my-project'],
		sub: APP_ID,
		iat: now,
		exp: now + 3600,
		...claims
	})
	const signature = sign(
		'RSA-SHA256',
		Buffer.from(`${header}.${payload}`),
		options.key ?? privateKey
	).toString('base64url')
	return `${header}.${payload}.${signature}`
}

const config = (env: Record<string, string | undefined>): ConfigService =>
	({ get: (key: string) => env[key] }) as unknown as ConfigService

const enabledConfig = config({
	FIREBASE_PROJECT_NUMBER: PROJECT,
	FIREBASE_APP_CHECK_APP_IDS: ` ${APP_ID} , 1:123456789012:ios:def `
})

const requestWith = (value?: string): Request =>
	({
		headers: value === undefined ? {} : { [APP_CHECK_HEADER]: value }
	}) as unknown as Request

describe('AppCheckVerifier', () => {
	const jwk = { ...publicKey.export({ format: 'jwk' }), kid: KID }
	let verifier: TestVerifier

	beforeEach(() => {
		verifier = new TestVerifier(enabledConfig, [jwk])
	})

	it('приймає валідний токен дозволеного застосунку', async () => {
		await expect(verifier.isAttested(requestWith(token()))).resolves.toBe(
			true
		)
	})

	it('без заголовка — не атестовано, JWKS не завантажується', async () => {
		await expect(verifier.isAttested(requestWith())).resolves.toBe(false)
		expect(verifier.fetches).toBe(0)
	})

	it('вимкнений без конфігурації навіть для валідного токена', async () => {
		const disabled = new TestVerifier(config({}), [jwk])
		expect(disabled.enabled).toBe(false)
		await expect(disabled.isAttested(requestWith(token()))).resolves.toBe(
			false
		)
	})

	it.each([
		['чужий підпис', token({}, { key: foreignKey })],
		['прострочений', token({ exp: Math.floor(Date.now() / 1000) - 120 })],
		[
			'чужий проєкт (iss)',
			token({ iss: 'https://firebaseappcheck.googleapis.com/999' })
		],
		['чужий проєкт (aud)', token({ aud: ['projects/999'] })],
		['недозволений App ID', token({ sub: '1:123456789012:android:other' })],
		['alg none', token({}, { header: { alg: 'none' } })],
		['невідомий kid', token({}, { header: { kid: 'other' } })],
		['не JWT', 'abc.def'],
		['сміття', 'a.b.c']
	])('відхиляє: %s', async (_case, value) => {
		await expect(verifier.verifyToken(value)).resolves.toBe(false)
	})

	it('підмінений payload ламає підпис', async () => {
		const [header, , signature] = token().split('.')
		const forged = encode({
			iss: `https://firebaseappcheck.googleapis.com/${PROJECT}`,
			aud: [`projects/${PROJECT}`],
			sub: APP_ID,
			exp: Math.floor(Date.now() / 1000) + 3600
		})
		await expect(
			verifier.verifyToken(`${header}.${forged}.${signature}`)
		).resolves.toBe(false)
	})

	it('кешує JWKS і не перезавантажує його на кожен запит', async () => {
		await verifier.verifyToken(token())
		await verifier.verifyToken(token())
		expect(verifier.fetches).toBe(1)
	})
})
