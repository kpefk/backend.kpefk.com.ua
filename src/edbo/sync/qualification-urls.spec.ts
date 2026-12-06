import { buildUpgradeUrlLookup } from './qualification-urls'

const end = new Date('2023-03-22T00:00:00Z')

describe('buildUpgradeUrlLookup', () => {
	it('carries the link over by the original EDEBO fragment', () => {
		const lookup = buildUpgradeUrlLookup([
			{
				rawText: 'Prometheus, Академічна доброчесність, 60 год',
				courseName: 'Академічна доброчесність',
				endDate: end,
				url: 'https://certs.example/1.pdf'
			}
		])
		expect(
			lookup({
				rawText: ' Prometheus, Академічна доброчесність, 60 год ',
				courseName: 'інша назва після парсингу',
				endDate: new Date('2024-01-01T00:00:00Z')
			})
		).toBe('https://certs.example/1.pdf')
	})

	it('falls back to course name and end date when HR edited the fragment', () => {
		const lookup = buildUpgradeUrlLookup([
			{
				rawText: 'стара редакція рядка',
				courseName: 'Академічна доброчесність',
				endDate: end,
				url: 'https://certs.example/1.pdf'
			}
		])
		expect(
			lookup({
				rawText: 'виправлена редакція рядка',
				courseName: 'академічна доброчесність ',
				endDate: new Date('2023-03-22T00:00:00Z')
			})
		).toBe('https://certs.example/1.pdf')
	})

	it('returns null for new courses and ignores rows without links', () => {
		const lookup = buildUpgradeUrlLookup([
			{ rawText: 'a', courseName: 'A', endDate: end, url: null }
		])
		expect(
			lookup({ rawText: 'a', courseName: 'A', endDate: end })
		).toBeNull()
		expect(
			lookup({ rawText: 'b', courseName: 'B', endDate: end })
		).toBeNull()
	})
})
