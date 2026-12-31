import { describe, expect, test } from 'bun:test'
import { htmlToText } from './html-to-text.ts'

describe('htmlToText', () => {
  test('strips tags, scripts, styles and comments', () => {
    const html = `
      <html>
        <head>
          <style>.x { color: red }</style>
          <script>console.log('nope')</script>
        </head>
        <body>
          <!-- hidden -->
          <h1>Title</h1>
          <p>Hello <strong>world</strong>!</p>
        </body>
      </html>
    `
    expect(htmlToText(html)).toBe('Title\nHello world!')
  })

  test('keeps block boundaries and decodes entities', () => {
    const html =
      '<p>Tom &amp; Jerry &lt;3</p><p>&quot;Hi&quot; &#39;there&#39; &#65; &#x42; &nbsp;end</p>'
    expect(htmlToText(html)).toBe('Tom & Jerry <3\n"Hi" \'there\' A B end')
    expect(htmlToText('<p>a&nbsp;&nbsp;b</p>')).toBe('a b')
  })

  test('creates line breaks for br/li and collapses spacing', () => {
    const html = '<ul><li>one</li><li>  two   items </li></ul>A<br>B<br/>C\n\n\n   D   E'
    expect(htmlToText(html)).toBe('one\ntwo items\nA\nB\nC\nD E')
  })

  test('returns empty string for empty or markup-only input', () => {
    expect(htmlToText('')).toBe('')
    expect(htmlToText('<div>   </div><script>x</script>')).toBe('')
  })

  test('handles case-insensitive tags and unclosed tags', () => {
    expect(htmlToText('<DIV>Hello<BR>World')).toBe('Hello\nWorld')
    expect(htmlToText('a < b > c')).toBe('a < b > c')
  })
})
