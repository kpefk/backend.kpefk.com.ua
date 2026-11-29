import * as React from 'react'

import { Callout, EmailLayout, FallbackLink, Note, Paragraph, PrimaryButton } from './email-layout'

interface EmailChangeTemplateProps {
	/** Origin фронтенду (ALLOWED_ORIGIN) — для логотипа. */
	origin:     string
	confirmUrl: string
}

/**
 * Лист підтвердження зміни email. Надсилається на НОВУ адресу — лише власник
 * нової скриньки може підтвердити зміну. Посилання дійсне 1 годину.
 */
export function EmailChangeTemplate({ origin, confirmUrl }: EmailChangeTemplateProps): React.JSX.Element {
	return (
		<EmailLayout origin={origin} preview="Підтвердження зміни email · MyKPEFK" title="Підтвердження зміни email">
			<Paragraph>
				Ми отримали запит на зміну email-адреси вашого облікового запису MyKPEFK
				на цю адресу. Натисніть кнопку нижче, щоб підтвердити зміну.
			</Paragraph>

			<PrimaryButton href={confirmUrl}>Підтвердити зміну email</PrimaryButton>

			<Callout>
				<strong>Посилання дійсне протягом 1 години.</strong>{' '}
				Після цього потрібно повторно запросити зміну email.
			</Callout>

			<FallbackLink href={confirmUrl} />

			<Note>
				Якщо ви не надсилали цей запит — просто проігноруйте лист. Поточна адреса залишиться без змін.
			</Note>
		</EmailLayout>
	)
}
