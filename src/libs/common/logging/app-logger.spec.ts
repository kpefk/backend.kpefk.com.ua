import { resolveLogLevels } from './app-logger'

describe('resolveLogLevels', () => {
	it('включає обраний рівень і всі важливіші', () => {
		expect(resolveLogLevels('warn')).toEqual(['warn', 'error', 'fatal'])
	})

	it('verbose вмикає всі рівні', () => {
		expect(resolveLogLevels('verbose')).toHaveLength(6)
	})
})
