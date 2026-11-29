import {
	Body,
	Button,
	Container,
	Head,
	Heading,
	Img,
	Preview,
	Section,
	Text,
} from '@react-email/components'
import { Html } from '@react-email/html'
import * as React from 'react'

/**
 * Токени зі світлої теми фронтенду (my.kpefk.com.ua/app/globals.css):
 * академічний синій brand-* + сланцеві нейтралі. Пошта не знає CSS-змінних
 * і темної теми, тому — лише літеральні hex-значення.
 */
export const C = {
	primary:      '#1f4fa3', // --brand-700 / --primary
	brand900:     '#132d63', // --brand-900 / --accent-foreground
	primaryLight: '#e8eefa', // --brand-100 / --primary-light
	foreground:   '#111c30', // --neutral-900
	muted:        '#56627a', // --neutral-600 / --muted-foreground
	border:       '#dde2ea', // --neutral-200
	secondary:    '#eef1f5', // --neutral-100 / --muted
	pageBg:       '#f6f8fa', // --neutral-50 / --background
	warning:      '#8a5d00', // --warning
	warningSoft:  '#fbf3dc', // --gold-100 / --warning-soft
	white:        '#ffffff',
} as const

export const FONT_SANS = '"IBM Plex Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif'
export const FONT_HEADING = '"Source Serif 4", Georgia, "Times New Roman", serif'
export const FONT_MONO = '"IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'

interface EmailLayoutProps {
	/** Origin фронтенду (ALLOWED_ORIGIN) — звідти береться email-logo.png. */
	origin:   string
	preview:  string
	title:    string
	children: React.ReactNode
}

/**
 * Спільна оболонка листів: шапка з логотипом, біла картка з заголовком,
 * службовий підпис і копірайт як на сторінках авторизації.
 */
export function EmailLayout({ origin, preview, title, children }: EmailLayoutProps) {
	return (
		<Html lang="uk">
			<Head>
				<meta name="color-scheme" content="light" />
				<meta name="supported-color-schemes" content="light" />
				{/* Apple Mail / iOS підвантажать шрифти фронтенду; Gmail і Outlook ігнорують <link> і беруть fallback-стек. */}
				<link
					rel="stylesheet"
					href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@500&family=IBM+Plex+Sans:wght@400;600&family=Source+Serif+4:opsz,wght@8..60,600&display=swap"
				/>
			</Head>
			<Preview>{preview}</Preview>
			<Body style={{ backgroundColor: C.pageBg, margin: 0, padding: 0, fontFamily: FONT_SANS, color: C.foreground }}>
				<Container style={{ maxWidth: '560px', margin: '0 auto', padding: '40px 16px' }}>

					{/* ── Шапка: логотип + назва продукту ─────────────────────── */}
					<Section style={{ marginBottom: '24px' }}>
						<table role="presentation" cellPadding={0} cellSpacing={0} style={{ borderCollapse: 'collapse' }}>
							<tbody>
								<tr>
									<td style={{ verticalAlign: 'middle', paddingRight: '12px' }}>
										{/* PNG-растр із public/logo.svg фронтенду: Gmail і Outlook не показують SVG у листах. */}
										<Img
											src={`${origin}/email-logo.png`}
											width="32"
											height="40"
											alt="КПЕФК"
											style={{ display: 'block' }}
										/>
									</td>
									<td style={{ verticalAlign: 'middle' }}>
										<Text style={{ margin: 0, fontFamily: FONT_HEADING, fontSize: '17px', fontWeight: 600, lineHeight: '20px', color: C.foreground, letterSpacing: '-0.015em' }}>
											MyKPEFK
										</Text>
										<Text style={{ margin: 0, fontSize: '12px', lineHeight: '16px', color: C.muted }}>
											Фаховий коледж ЛНТУ
										</Text>
									</td>
								</tr>
							</tbody>
						</table>
					</Section>

					{/* ── Картка ──────────────────────────────────────────────── */}
					<Section style={{
						backgroundColor: C.white,
						border: `1px solid ${C.border}`,
						borderRadius: '16px',
						boxShadow: '0 1px 2px 0 rgba(15,28,52,0.04), 0 4px 16px 0 rgba(15,28,52,0.06)',
					}}>
						<Section style={{ padding: '36px 40px 32px' }}>
							<Heading as="h1" style={{
								margin: '0 0 12px 0',
								fontFamily: FONT_HEADING,
								fontSize: '26px',
								fontWeight: 600,
								lineHeight: '1.25',
								letterSpacing: '-0.015em',
								color: C.foreground,
							}}>
								{title}
							</Heading>
							{children}
						</Section>
					</Section>

					{/* ── Підвал ──────────────────────────────────────────────── */}
					<Section style={{ textAlign: 'center', padding: '24px 16px 0' }}>
						<Text style={{ margin: '0 0 6px 0', fontSize: '12px', lineHeight: '1.6', color: C.muted }}>
							Цей лист надіслано автоматично — будь ласка, не відповідайте на нього.
						</Text>
						<Text style={{ margin: 0, fontSize: '12px', lineHeight: '1.6', color: C.muted }}>
							© {new Date().getFullYear()} ВСП КПЕФК ЛНТУ. Усі права захищено.
						</Text>
					</Section>

				</Container>
			</Body>
		</Html>
	)
}

/** Основний абзац тексту в картці. */
export function Paragraph({ children, style }: { children: React.ReactNode; style?: React.CSSProperties }) {
	return (
		<Text style={{ margin: '0 0 24px 0', fontSize: '15px', lineHeight: '1.7', color: C.muted, ...style }}>
			{children}
		</Text>
	)
}

/** Основна кнопка — як shadcn Button (default) на фронтенді. */
export function PrimaryButton({ href, children }: { href: string; children: React.ReactNode }) {
	return (
		<Section style={{ margin: '4px 0 28px' }}>
			<Button
				href={href}
				style={{
					backgroundColor: C.primary,
					color:           C.white,
					fontSize:        '15px',
					fontWeight:      600,
					lineHeight:      '1',
					borderRadius:    '10px',
					padding:         '14px 28px',
					textDecoration:  'none',
					display:         'inline-block',
				}}
			>
				{children}
			</Button>
		</Section>
	)
}

/** Резервне посилання текстом — на випадок, якщо кнопка не відображається. */
export function FallbackLink({ href }: { href: string }) {
	return (
		<Text style={{ margin: '0 0 24px 0', fontSize: '13px', lineHeight: '1.6', color: C.muted }}>
			Якщо кнопка не працює, скопіюйте посилання в адресний рядок браузера:
			<br />
			<a href={href} style={{ color: C.primary, wordBreak: 'break-all' }}>{href}</a>
		</Text>
	)
}

/** Великий моноширинний код (2FA, тимчасовий пароль). */
export function CodeBlock({ children }: { children: React.ReactNode }) {
	return (
		<Section style={{
			backgroundColor: C.secondary,
			border:          `1px solid ${C.border}`,
			borderRadius:    '12px',
			padding:         '18px 20px',
			margin:          '0 0 24px 0',
			textAlign:       'center',
		}}>
			<Text style={{
				margin:        0,
				fontFamily:    FONT_MONO,
				fontSize:      '28px',
				fontWeight:    500,
				lineHeight:    '1.2',
				letterSpacing: '0.2em',
				color:         C.brand900,
			}}>
				{children}
			</Text>
		</Section>
	)
}

/** Інформаційна плашка (info-soft / warning-soft з фронтенду). */
export function Callout({ tone = 'info', children }: { tone?: 'info' | 'warning'; children: React.ReactNode }) {
	const bg = tone === 'warning' ? C.warningSoft : C.primaryLight
	const fg = tone === 'warning' ? C.warning : C.brand900
	return (
		<Section style={{ backgroundColor: bg, borderRadius: '10px', padding: '14px 18px', margin: '0 0 24px 0' }}>
			<Text style={{ margin: 0, fontSize: '13px', lineHeight: '1.6', color: fg }}>
				{children}
			</Text>
		</Section>
	)
}

/** Дрібна примітка внизу картки (безпека). */
export function Note({ children }: { children: React.ReactNode }) {
	return (
		<Text style={{ margin: 0, paddingTop: '20px', borderTop: `1px solid ${C.border}`, fontSize: '13px', lineHeight: '1.6', color: C.muted }}>
			{children}
		</Text>
	)
}
