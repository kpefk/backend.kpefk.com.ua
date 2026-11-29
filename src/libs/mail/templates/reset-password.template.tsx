import * as React from 'react'

import { Callout, EmailLayout, FallbackLink, Note, Paragraph, PrimaryButton } from './email-layout'

interface ResetPasswordTemplateProps {
	/** Origin фронтенду (ALLOWED_ORIGIN). */
	domain: string
	token:  string
}

/**
 * Лист скидання пароля. Посилання веде на /reset-password фронтенду і дійсне 1 годину.
 */
export function ResetPasswordTemplate({ domain, token }: ResetPasswordTemplateProps): React.JSX.Element {
	const resetLink = `${domain}/reset-password?token=${encodeURIComponent(token)}`

	return (
		<EmailLayout origin={domain} preview="Скидання пароля · MyKPEFK" title="Відновлення пароля">
			<Paragraph>
				Ми отримали запит на скидання пароля для вашого облікового запису MyKPEFK.
				Натисніть кнопку нижче, щоб встановити новий пароль.
			</Paragraph>

			<PrimaryButton href={resetLink}>Встановити новий пароль</PrimaryButton>

			<Callout>
				<strong>Посилання дійсне протягом 1 години.</strong>{' '}
				Після цього потрібно повторно запросити відновлення пароля.
			</Callout>

			<FallbackLink href={resetLink} />

			<Note>
				Якщо ви не надсилали цей запит — просто проігноруйте лист. Ваш пароль залишиться без змін.
			</Note>
		</EmailLayout>
	)
}
