import * as React from 'react'

import { Callout, CodeBlock, EmailLayout, Note, Paragraph, PrimaryButton } from './email-layout'

interface TempPasswordTemplateProps {
	/** Origin фронтенду (ALLOWED_ORIGIN) — для логотипа і посилання на вхід. */
	origin:   string
	password: string
}

/**
 * Лист із тимчасовим паролем для облікового запису, створеного адміністратором.
 */
export function TempPasswordTemplate({ origin, password }: TempPasswordTemplateProps): React.JSX.Element {
	return (
		<EmailLayout origin={origin} preview="Ваші дані для входу в MyKPEFK" title="Ваші дані для входу">
			<Paragraph>
				Вітаємо! Адміністратор створив для вас обліковий запис у MyKPEFK — цифровій
				платформі коледжу для студентів і викладачів. Ваш тимчасовий пароль:
			</Paragraph>

			<CodeBlock>{password}</CodeBlock>

			<PrimaryButton href={`${origin}/sign-in`}>Увійти до MyKPEFK</PrimaryButton>

			<Callout tone="warning">
				<strong>Змініть пароль одразу після першого входу.</strong>{' '}
				Тимчасовий пароль передано відкритим каналом, тому він не є надійним.
			</Callout>

			<Note>
				Якщо ви не очікували цього листа — зверніться до адміністратора системи.
			</Note>
		</EmailLayout>
	)
}
