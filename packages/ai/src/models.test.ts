import { describe, expect, test } from 'bun:test'
import { createModels } from './models.ts'
import { fauxModel, fauxProvider } from './providers/faux.ts'

describe('Models', () => {
  const model = fauxModel()

  test('streams through a registered provider', async () => {
    const models = createModels([
      fauxProvider({ responses: [{ content: [{ type: 'text', text: 'pong' }] }] })
    ])

    const message = await models.complete(model, { messages: [] })
    expect(message.stopReason).toBe('stop')
    expect(message.content).toEqual([{ type: 'text', text: 'pong' }])
  })

  test('returns an error stream when the provider is not registered', async () => {
    const models = createModels()
    const message = await models.complete(model, { messages: [] })
    expect(message.stopReason).toBe('error')
    expect(message.errorMessage).toContain('Provider "faux" is not registered')
  })

  test('indexes static model catalogs of registered providers', () => {
    const catalogModel = fauxModel('faux-2')
    const models = createModels([
      { id: 'faux', models: [catalogModel], stream: fauxProvider({ responses: [] }).stream }
    ])

    expect(models.getModel('faux', 'faux-2')).toBe(catalogModel)
    expect(models.listModels()).toEqual([catalogModel])
    expect(models.getProvider('faux')?.id).toBe('faux')
  })
})
