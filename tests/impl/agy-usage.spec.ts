import { describe, expect, it } from 'vitest'
import { agyUsageArgs, parseAgyUsageOutput } from '../../src/impl.ts'

const fixture = {
  conversation_id: '',
  status: 'SUCCESS',
  num_turns: 0,
  usage: { input_tokens: 0, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 0 },
  command: {
    name: 'usage',
    data: {
      groups: [{
        name: 'Gemini Models',
        description: 'Shared quota',
        buckets: [
          { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.974, reset_time: '2026-12-10T10:31:42Z' },
          { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.897, reset_time: '2026-12-03T15:31:42Z' },
        ],
      }],
    },
  },
}

describe('agyUsageArgs', () => {
  it('keeps only store/project flags and appends the read-only subcommand', () => {
    expect(agyUsageArgs({ args: ['acp', '--dangerously-skip-permissions', '--gemini-dir', '/g', '--project=p', '--login', '-p', 'hello'] }))
      .toEqual(['--gemini-dir', '/g', '--project=p', 'usage', '--json'])
  })

  it('does not forward ACP, login, prompt or print flags', () => {
    expect(agyUsageArgs({ args: ['acp', '--login', '--prompt', 'hello', '--output-format', 'json'] }))
      .toEqual(['usage', '--json'])
  })
})

describe('parseAgyUsageOutput', () => {
  it('parses groups and buckets without identity fields', () => {
    expect(parseAgyUsageOutput(JSON.stringify(fixture))).toEqual([{
      name: 'Gemini Models',
      description: 'Shared quota',
      buckets: [
        { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remainingFraction: 0.974, resetTime: '2026-12-10T10:31:42Z' },
        { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remainingFraction: 0.897, resetTime: '2026-12-03T15:31:42Z' },
      ],
    }])
  })

  it('keeps disabled and absolute-amount buckets', () => {
    const raw = {
      ...fixture,
      command: { data: { groups: [{ name: 'Credits', buckets: [
        { id: 'credits', name: 'AI Credits', window: 'cycle', remaining_amount: 12.5, reset_time: '2026-12-31T00:00:00Z' },
        { id: 'old-bucket', name: 'Old', window: 'weekly', disabled: true },
      ] }] } },
    }
    expect(parseAgyUsageOutput(JSON.stringify(raw))?.[0]?.buckets).toEqual([
      { id: 'credits', name: 'AI Credits', window: 'cycle', remainingAmount: 12.5, resetTime: '2026-12-31T00:00:00Z' },
      { id: 'old-bucket', name: 'Old', window: 'weekly', disabled: true },
    ])
  })

  it('rejects malformed output and accidental model turns', () => {
    expect(parseAgyUsageOutput('not json')).toBeUndefined()
    expect(parseAgyUsageOutput(JSON.stringify({ ...fixture, num_turns: 1 }))).toBeUndefined()
    expect(parseAgyUsageOutput(JSON.stringify({ ...fixture, num_turns: '0' }))).toBeUndefined()
    expect(parseAgyUsageOutput(JSON.stringify({ ...fixture, usage: { ...fixture.usage, total_tokens: 1 } }))).toBeUndefined()
    expect(parseAgyUsageOutput(JSON.stringify({ ...fixture, usage: { ...fixture.usage, total_tokens: '1' } }))).toBeUndefined()
    expect(parseAgyUsageOutput(JSON.stringify({ ...fixture, command: { data: { groups: [] } } }))).toBeUndefined()
  })
})
