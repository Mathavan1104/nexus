import { describe, expect, it } from 'vitest'
import type { DomainError, Result } from '../../result.ts'
import type { DomainEventName } from './event-names.ts'
import { defineGuard, defineMachine, type NoContext, type TransitionTable } from './machine.ts'

/**
 * Harness behaviour. The nine (plus five) real machines are exercised in machines.test.ts;
 * this file pins the contract they all rely on.
 */

type LightState = 'off' | 'on' | 'burnt_out'
type LightCommand = 'FLIP_ON' | 'FLIP_OFF' | 'BURN_OUT'
type LightEvent = 'system.light.switched_on@1' | 'system.light.switched_off@1'

interface LightContext {
  readonly powered: boolean
}

const hasPower = defineGuard<LightContext>(
  'hasPower',
  'the circuit has no power',
  (context) => context.powered,
)

const lightMachine = defineMachine<LightState, LightCommand, LightEvent, LightContext>({
  name: 'Light',
  initial: 'off',
  states: ['off', 'on', 'burnt_out'],
  commands: ['FLIP_ON', 'FLIP_OFF', 'BURN_OUT'],
  transitions: {
    off: {
      FLIP_ON: { to: 'on', events: ['system.light.switched_on@1'], guard: hasPower },
      FLIP_OFF: null,
      BURN_OUT: { to: 'burnt_out', events: [] },
    },
    on: {
      FLIP_ON: null,
      FLIP_OFF: { to: 'off', events: ['system.light.switched_off@1'] },
      BURN_OUT: { to: 'burnt_out', events: [] },
    },
    burnt_out: { FLIP_ON: null, FLIP_OFF: null, BURN_OUT: null },
  },
})

const POWERED: LightContext = { powered: true }
const UNPOWERED: LightContext = { powered: false }

function expectErr<T>(result: Result<T, DomainError>): DomainError {
  if (result.ok) throw new Error(`expected Err, received Ok: ${JSON.stringify(result.value)}`)
  return result.error
}

function expectOk<T>(result: Result<T, DomainError>): T {
  if (!result.ok) throw new Error(`expected Ok, received Err: ${result.error.message}`)
  return result.value
}

describe('defineMachine — legal transitions', () => {
  it('produces the next state and the declared events', () => {
    const outcome = expectOk(lightMachine.apply('off', 'FLIP_ON', POWERED))
    expect(outcome).toEqual({
      machine: 'Light',
      from: 'off',
      to: 'on',
      command: 'FLIP_ON',
      events: ['system.light.switched_on@1'],
    })
  })

  it('does not mutate the machine — applying twice from the same state is identical', () => {
    const first = expectOk(lightMachine.apply('off', 'FLIP_ON', POWERED))
    const second = expectOk(lightMachine.apply('off', 'FLIP_ON', POWERED))
    expect(second).toEqual(first)
  })
})

describe('defineMachine — illegal transitions', () => {
  it('returns a typed INVALID_TRANSITION rather than throwing or no-opping (02 §10)', () => {
    const result = lightMachine.apply('burnt_out', 'FLIP_ON', POWERED)
    expect(result.ok).toBe(false)
    const error = expectErr(result)
    expect(error.code).toBe('INVALID_TRANSITION')
    expect(error.detail?.['kind']).toBe('no_rule')
    expect(error.detail?.['from']).toBe('burnt_out')
    expect(error.detail?.['command']).toBe('FLIP_ON')
  })

  it('names the commands that would have worked, so the caller can say something useful', () => {
    const error = expectErr(lightMachine.apply('on', 'FLIP_ON', POWERED))
    expect(error.detail?.['allowed']).toEqual(['FLIP_OFF', 'BURN_OUT'])
  })

  it('emits no events when it refuses', () => {
    const result = lightMachine.apply('burnt_out', 'FLIP_ON', POWERED)
    expect('value' in result).toBe(false)
  })
})

describe('defineMachine — guards', () => {
  it('blocks the transition and reports the reason, not just a refusal', () => {
    const error = expectErr(lightMachine.apply('off', 'FLIP_ON', UNPOWERED))
    expect(error.code).toBe('INVALID_TRANSITION')
    expect(error.detail?.['kind']).toBe('guard_failed')
    expect(error.detail?.['guard']).toBe('hasPower')
    expect(error.message).toContain('the circuit has no power')
  })

  it('distinguishes "not allowed here" from "not allowed yet"', () => {
    // The distinction is what lets the UI show a disabled button with a tooltip for one
    // and hide the affordance entirely for the other.
    expect(expectErr(lightMachine.apply('off', 'FLIP_ON', UNPOWERED)).detail?.['kind']).toBe(
      'guard_failed',
    )
    expect(expectErr(lightMachine.apply('off', 'FLIP_OFF', UNPOWERED)).detail?.['kind']).toBe(
      'no_rule',
    )
  })

  it('excludes guard-blocked commands from availableFrom but not from commandsFrom', () => {
    expect(lightMachine.commandsFrom('off')).toEqual(['FLIP_ON', 'BURN_OUT'])
    expect(lightMachine.availableFrom('off', UNPOWERED)).toEqual(['BURN_OUT'])
    expect(lightMachine.availableFrom('off', POWERED)).toEqual(['FLIP_ON', 'BURN_OUT'])
  })

  it('reflects guard results in can()', () => {
    expect(lightMachine.can('off', 'FLIP_ON', POWERED)).toBe(true)
    expect(lightMachine.can('off', 'FLIP_ON', UNPOWERED)).toBe(false)
  })
})

describe('defineMachine — boundary parsing', () => {
  it('rejects a status value that is not in the vocabulary as VALIDATION_FAILED', () => {
    // A corrupted `status` column is a data-integrity problem, not "you cannot do that".
    const error = expectErr(lightMachine.applyUnchecked('dimmed', 'FLIP_ON', POWERED))
    expect(error.code).toBe('VALIDATION_FAILED')
    expect(error.detail?.['field']).toBe('state')
  })

  it('rejects an unknown command as VALIDATION_FAILED', () => {
    const error = expectErr(lightMachine.applyUnchecked('off', 'DIM', POWERED))
    expect(error.code).toBe('VALIDATION_FAILED')
    expect(error.detail?.['field']).toBe('command')
  })

  it('still applies the machine once both values parse', () => {
    expect(expectOk(lightMachine.applyUnchecked('off', 'FLIP_ON', POWERED)).to).toBe('on')
  })

  it('exposes zod schemas for the persisted column', () => {
    expect(lightMachine.stateSchema.safeParse('on').success).toBe(true)
    expect(lightMachine.stateSchema.safeParse('DIMMED').success).toBe(false)
    expect(lightMachine.stateSchema.safeParse(null).success).toBe(false)
    expect(lightMachine.commandSchema.safeParse('FLIP_ON').success).toBe(true)
  })
})

describe('defineMachine — derived facts', () => {
  it('derives terminal states from the table rather than a second list', () => {
    expect(lightMachine.terminalStates).toEqual(['burnt_out'])
    expect(lightMachine.isTerminal('burnt_out')).toBe(true)
    expect(lightMachine.isTerminal('off')).toBe(false)
  })

  it('collects every emitted event once, in declaration order', () => {
    expect(lightMachine.events).toEqual([
      'system.light.switched_on@1',
      'system.light.switched_off@1',
    ])
  })

  it('describes itself as erased data for catalogs and diagrams', () => {
    const described = lightMachine.describe()
    expect(described.name).toBe('Light')
    expect(described.rules).toContainEqual({
      from: 'off',
      command: 'FLIP_ON',
      to: 'on',
      guard: 'hasPower',
      events: ['system.light.switched_on@1'],
    })
    expect(described.rules.find((rule) => rule.command === 'BURN_OUT')?.guard).toBeNull()
  })
})

type Tiny = 'a' | 'b'
type TinyTable = TransitionTable<Tiny, 'GO', DomainEventName, NoContext>

const tinyTable: TinyTable = {
  a: { GO: { to: 'b', events: [] } },
  b: { GO: null },
}

const buildTiny = (initial: Tiny, transitions: TinyTable) =>
  defineMachine<Tiny, 'GO', DomainEventName, NoContext>({
    name: 'Bad',
    initial,
    states: ['a', 'b'],
    commands: ['GO'],
    transitions,
  })

describe('defineMachine — malformed specs fail at import time, not in production', () => {
  it('rejects an initial state that is not in the state list', () => {
    expect(() => buildTiny('z' as Tiny, tinyTable)).toThrow(/initial state/)
  })

  it('rejects a transition targeting a state that does not exist', () => {
    expect(() =>
      buildTiny('a', { a: { GO: { to: 'ghost' as Tiny, events: [] } }, b: { GO: null } }),
    ).toThrow(/targets a state that does not exist/)
  })

  it('rejects an event name that violates the C5 grammar', () => {
    expect(() =>
      buildTiny('a', {
        // Missing the entity segment — precisely 06 §8's `capture.created` defect.
        a: { GO: { to: 'b', events: ['system.created@1' as DomainEventName] } },
        b: { GO: null },
      }),
    ).toThrow(/CONTRACTS C5 grammar/)
  })

  it('rejects a cell the author skipped, even when a JS caller sneaks past the types', () => {
    const gappy = { a: {}, b: { GO: null } } as unknown as TinyTable
    expect(() => buildTiny('a', gappy)).toThrow(/has no entry for command "GO"/)
  })

  it('rejects a row for a state that was renamed away', () => {
    const stale = {
      a: { GO: null },
      b: { GO: null },
      old_name: { GO: null },
    } as unknown as TinyTable
    expect(() => buildTiny('a', stale)).toThrow(/not a declared state/)
  })
})

describe('defineMachine — exhaustiveness is a type error, not a runtime surprise', () => {
  /**
   * This assertion lives in the type system. If the harness ever stops requiring the full
   * state × command product, TypeScript reports an unused `@ts-expect-error` here and
   * `pnpm typecheck` fails — which is the only way to test a compile-time guarantee.
   */
  const partial: TransitionTable<Tiny, 'GO' | 'STOP', DomainEventName, NoContext> = {
    a: { GO: { to: 'b', events: [] }, STOP: null },
    // @ts-expect-error — state `b` has no entry for command STOP, and the harness
    // requires the full state × command product. The directive sits on the offending
    // property rather than the declaration, so it fails if the error ever moves.
    b: { GO: null },
  }

  it('also refuses the same table at runtime, so JS callers are not exempt', () => {
    expect(() =>
      defineMachine<Tiny, 'GO' | 'STOP', DomainEventName, NoContext>({
        name: 'Partial',
        initial: 'a',
        states: ['a', 'b'],
        commands: ['GO', 'STOP'],
        transitions: partial,
      }),
    ).toThrow(/has no entry for command "STOP"/)
  })
})
