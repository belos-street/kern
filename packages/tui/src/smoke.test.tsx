import { expect, test } from 'bun:test'
import { Text } from 'ink'
import { render } from 'ink-testing-library'

test('ink package renders under Bun', () => {
  const app = render(<Text color="green">tui-ok</Text>)
  expect(app.lastFrame()).toContain('tui-ok')
  app.unmount()
})
