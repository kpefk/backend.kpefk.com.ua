import * as React from 'react'

import { CodeBlock, EmailLayout, Note, Paragraph } from './email-layout'

interface TwoFactorAuthTemplateProps {
	/** Origin фронтенду (ALLOWED_ORIGIN) — для логотипа. */
	origin: string
	token:  string
}

/**
 * Лист із кодом двофакторної автентифікації для завершення входу.
 */
export function TwoFactorAuthTemplate({ origin, token }: TwoFactorAuthTemplateProps): React.JSX.Element {
	return (
		<EmailLayout origin={origin} preview={`Код підтвердження входу: ${token}`} title="Підтвердження входу">
			<Paragraph>
				Щоб завершити вхід до MyKPEFK, введіть цей код на сторінці авторизації:
			</Paragraph>

			<CodeBlock>{token}</CodeBlock>

			<Paragraph style={{ fontSize: '13px' }}>
				Нікому не повідомляйте цей код — працівники коледжу ніколи його не запитують.
			</Paragraph>

			<Note>
				Якщо ви не намагалися увійти — проігноруйте лист і змініть пароль: хтось може знати ваш поточний.
			</Note>
		</EmailLayout>
	)
}
