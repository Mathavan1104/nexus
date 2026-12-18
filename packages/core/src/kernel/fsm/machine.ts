import { z } from 'zod'
import { domainError, err, ok, type DomainError, type Result } from '../../result.ts'
import { isDomainEventName, type DomainEventName } from './event-names.ts'

/**
 * The FSM harness (ADR-013, doc 02 §10).
 *
 * Entities with a lifecycle get a flat typed transition map — `(state, command) →
 * { state', events[] }` — persisted as a `status` column and mutated only through
 * commands. ADR-013 rejected XState deliberately: our machines are 4–7 states with no
 * hierarchy or parallelism, and a transition map that the compiler checks is both
 * dependency-free and readable by someone who has never met the library.
 *
 * **The central property is exhaustiveness.** `TransitionTable` is a mapped type over the
 * full state × command product, so a pair the author forgot is a type error at the
 * definition site rather than an `undefined` at runtime. That is the entire reason this
 * abstraction exists — a hand-written `switch` gives you the same runtime behaviour and
 * none of the guarantee. Terminal states still spell out every command as `null`; the
 * verbosity is the point, because "we never wrote that down" and "that is illegal" are
 * different claims and only one of them survives a refactor.
 *
 * Illegal transitions are values, not exceptions: `apply` returns
 * `Err<DomainError>` with code `INVALID_TRANSITION`. Doc 02 §10 requires this explicitly
 * ("never throw strings, never silently no-op") because a silent no-op in a state machine
 * that drives an autonomous agent is a bug that only shows up as missing work.
 */

/** Context type for machines whose transitions have no guards. */
export type NoContext = Readonly<Record<string, never>>

/** The single shared instance, so callers do not allocate an empty object per transition. */
export const NO_CONTEXT: NoContext = Object.freeze({})

/**
 * A pure predicate over the aggregate, plus the human reason it refused.
 *
 * The reason is not decoration. A guard that fails with "invalid transition" tells the
 * user nothing; "cannot complete: 3 tasks are still open" is the whole difference between
 * a UI that explains itself (product principle #2) and one that just says no.
 */
export interface Guard<Ctx> {
  readonly name: string
  readonly reason: string
  readonly holds: (context: Ctx) => boolean
}

export function defineGuard<Ctx>(
  name: string,
  reason: string,
  holds: (context: Ctx) => boolean,
): Guard<Ctx> {
  return { name, reason, holds }
}

export interface TransitionRule<S extends string, E extends DomainEventName, Ctx> {
  readonly to: S
  /** Emitted only when the transition is taken and its guard (if any) held. */
  readonly events: readonly E[]
  readonly guard?: Guard<Ctx>
}

/**
 * The full state × command product. Every cell is either a rule or an explicit `null`
 * meaning "illegal from here". Omitting a cell does not compile.
 */
export type TransitionTable<
  S extends string,
  C extends string,
  E extends DomainEventName,
  Ctx,
> = {
  readonly [From in S]: {
    readonly [Command in C]: TransitionRule<S, E, Ctx> | null
  }
}

export interface MachineSpec<
  S extends string,
  C extends string,
  E extends DomainEventName,
  Ctx,
> {
  /** Entity name, e.g. `'Task'`. Appears in every error message this machine produces. */
  readonly name: string
  readonly initial: S
  readonly states: readonly S[]
  readonly commands: readonly C[]
  readonly transitions: TransitionTable<S, C, E, Ctx>
}

export interface TransitionOutcome<
  S extends string,
  C extends string,
  E extends DomainEventName,
> {
  readonly machine: string
  readonly from: S
  readonly to: S
  readonly command: C
  /** Append these to the outbox in the same transaction as the status write (ADR-006). */
  readonly events: readonly E[]
}

/** Erased, inspectable description — for tests, docs, and the `packages/events` catalog. */
export interface MachineRuleDescription {
  readonly from: string
  readonly command: string
  readonly to: string
  readonly guard: string | null
  readonly events: readonly string[]
}

export interface MachineDescription {
  readonly name: string
  readonly initial: string
  readonly states: readonly string[]
  readonly commands: readonly string[]
  readonly terminalStates: readonly string[]
  readonly rules: readonly MachineRuleDescription[]
  /** Every distinct event this machine can emit, in first-declared order. */
  readonly events: readonly string[]
}

export interface Machine<S extends string, C extends string, E extends DomainEventName, Ctx> {
  readonly name: string
  readonly initial: S
  readonly states: readonly S[]
  readonly commands: readonly C[]
  /** States from which no command is legal. Derived, so it can never disagree with the table. */
  readonly terminalStates: readonly S[]
  readonly events: readonly E[]

  /** Boundary validators for the persisted `status` column and for command inputs. */
  readonly stateSchema: z.ZodType<S, z.ZodTypeDef, unknown>
  readonly commandSchema: z.ZodType<C, z.ZodTypeDef, unknown>

  isState(value: unknown): value is S
  isCommand(value: unknown): value is C
  isTerminal(state: S): boolean

  /** Commands with a rule out of `state`, ignoring guards. */
  commandsFrom(state: S): readonly C[]
  /** Commands that would actually succeed right now, guards evaluated against `context`. */
  availableFrom(state: S, context: Ctx): readonly C[]
  can(state: S, command: C, context: Ctx): boolean

  apply(state: S, command: C, context: Ctx): Result<TransitionOutcome<S, C, E>, DomainError>
  /**
   * `apply` for values that arrived from outside the type system — a `status` column, a
   * tRPC input, a job payload. Unknown vocabulary is `VALIDATION_FAILED`, not
   * `INVALID_TRANSITION`: a status SQLite should never have held is a data-integrity
   * problem, and collapsing it into "you can't do that" hides a corrupted row.
   */
  applyUnchecked(
    state: unknown,
    command: unknown,
    context: Ctx,
  ): Result<TransitionOutcome<S, C, E>, DomainError>

  describe(): MachineDescription
}

function vocabularySchema<T extends string>(
  values: readonly T[],
  label: string,
): z.ZodType<T, z.ZodTypeDef, unknown> {
  const allowed = new Set<string>(values)
  return z.unknown().refine(
    (value): value is T => typeof value === 'string' && allowed.has(value),
    { message: `expected ${label}: one of ${values.join(' | ')}` },
  )
}

/**
 * Structural validation of a spec at definition time.
 *
 * The compiler already proves the shape for TypeScript callers, so this looks redundant —
 * it is not. `defineMachine` runs at import, which is the cheapest possible moment to
 * fail, and it catches the two things types cannot: an event name that violates the C5
 * grammar, and a `to:` pointing at a state that was renamed everywhere except here.
 */
function assertWellFormed<S extends string, C extends string, E extends DomainEventName, Ctx>(
  spec: MachineSpec<S, C, E, Ctx>,
): void {
  const where = `FSM "${spec.name}"`

  if (spec.states.length === 0) throw new Error(`${where}: declares no states`)
  if (spec.commands.length === 0) throw new Error(`${where}: declares no commands`)

  const states = new Set<string>(spec.states)
  const commands = new Set<string>(spec.commands)
  if (states.size !== spec.states.length) throw new Error(`${where}: duplicate state names`)
  if (commands.size !== spec.commands.length) throw new Error(`${where}: duplicate command names`)
  if (!states.has(spec.initial)) {
    throw new Error(`${where}: initial state "${spec.initial}" is not one of its states`)
  }

  // Re-read the table through a widened type so missing cells are observable at runtime.
  // A mapped type says they cannot exist; a JS consumer or a hand-edited object can still
  // produce one, and `undefined.to` at 3 a.m. is a worse diagnostic than this throw.
  const table = spec.transitions as unknown as Record<
    string,
    Record<string, TransitionRule<S, E, Ctx> | null | undefined> | undefined
  >

  for (const rowKey of Object.keys(table)) {
    if (!states.has(rowKey)) {
      throw new Error(`${where}: transitions has a row "${rowKey}" that is not a declared state`)
    }
  }

  for (const from of spec.states) {
    const row = table[from]
    if (row === undefined) throw new Error(`${where}: transitions is missing the row for "${from}"`)

    for (const cellKey of Object.keys(row)) {
      if (!commands.has(cellKey)) {
        throw new Error(
          `${where}: state "${from}" maps a command "${cellKey}" that is not declared`,
        )
      }
    }

    for (const command of spec.commands) {
      const rule = row[command]
      if (rule === undefined) {
        throw new Error(
          `${where}: state "${from}" has no entry for command "${command}" — write \`null\` if it is illegal`,
        )
      }
      if (rule === null) continue

      if (!states.has(rule.to)) {
        throw new Error(
          `${where}: ${from} --${command}--> "${rule.to}" targets a state that does not exist`,
        )
      }
      for (const event of rule.events) {
        if (!isDomainEventName(event)) {
          throw new Error(
            `${where}: ${from} --${command}--> ${rule.to} emits "${event}", which violates the ` +
              `CONTRACTS C5 grammar context.entity.verb_past@version`,
          )
        }
      }
    }
  }
}

export function defineMachine<
  S extends string,
  C extends string,
  E extends DomainEventName,
  Ctx = NoContext,
>(spec: MachineSpec<S, C, E, Ctx>): Machine<S, C, E, Ctx> {
  assertWellFormed(spec)

  const stateValues = new Set<string>(spec.states)
  const commandValues = new Set<string>(spec.commands)

  const isState = (value: unknown): value is S =>
    typeof value === 'string' && stateValues.has(value)
  const isCommand = (value: unknown): value is C =>
    typeof value === 'string' && commandValues.has(value)

  const ruleFor = (from: S, command: C): TransitionRule<S, E, Ctx> | null =>
    spec.transitions[from][command]

  const commandsFrom = (state: S): readonly C[] =>
    spec.commands.filter((command) => ruleFor(state, command) !== null)

  // Terminality is derived, never declared. A second list of terminal states is a second
  // thing to forget to update when a transition is added — this one cannot drift.
  const terminalStates = spec.states.filter((state) => commandsFrom(state).length === 0)

  const emitted: E[] = []
  const seenEvents = new Set<string>()
  for (const from of spec.states) {
    for (const command of spec.commands) {
      const rule = ruleFor(from, command)
      if (rule === null) continue
      for (const event of rule.events) {
        if (seenEvents.has(event)) continue
        seenEvents.add(event)
        emitted.push(event)
      }
    }
  }

  const apply = (
    state: S,
    command: C,
    context: Ctx,
  ): Result<TransitionOutcome<S, C, E>, DomainError> => {
    const rule = ruleFor(state, command)

    if (rule === null) {
      return err(
        domainError(
          'INVALID_TRANSITION',
          `${spec.name}: "${command}" is not legal in state "${state}"`,
          {
            kind: 'no_rule',
            machine: spec.name,
            from: state,
            command,
            allowed: commandsFrom(state),
          },
        ),
      )
    }

    const guard = rule.guard
    if (guard !== undefined && !guard.holds(context)) {
      return err(
        domainError(
          'INVALID_TRANSITION',
          `${spec.name}: "${command}" from "${state}" is blocked — ${guard.reason}`,
          {
            kind: 'guard_failed',
            machine: spec.name,
            from: state,
            to: rule.to,
            command,
            guard: guard.name,
            reason: guard.reason,
          },
        ),
      )
    }

    return ok({
      machine: spec.name,
      from: state,
      to: rule.to,
      command,
      events: rule.events,
    })
  }

  return {
    name: spec.name,
    initial: spec.initial,
    states: spec.states,
    commands: spec.commands,
    terminalStates,
    events: emitted,
    stateSchema: vocabularySchema(spec.states, `a ${spec.name} state`),
    commandSchema: vocabularySchema(spec.commands, `a ${spec.name} command`),
    isState,
    isCommand,
    isTerminal: (state) => terminalStates.includes(state),
    commandsFrom,
    availableFrom: (state, context) =>
      spec.commands.filter((command) => {
        const rule = ruleFor(state, command)
        if (rule === null) return false
        const guard = rule.guard
        return guard === undefined || guard.holds(context)
      }),
    can: (state, command, context) => apply(state, command, context).ok,
    apply,
    applyUnchecked: (state, command, context) => {
      if (!isState(state)) {
        return err(
          domainError('VALIDATION_FAILED', `${spec.name}: "${String(state)}" is not a known state`, {
            machine: spec.name,
            field: 'state',
            received: state,
            expected: spec.states,
          }),
        )
      }
      if (!isCommand(command)) {
        return err(
          domainError(
            'VALIDATION_FAILED',
            `${spec.name}: "${String(command)}" is not a known command`,
            {
              machine: spec.name,
              field: 'command',
              received: command,
              expected: spec.commands,
            },
          ),
        )
      }
      return apply(state, command, context)
    },
    describe: () => {
      const rules: MachineRuleDescription[] = []
      for (const from of spec.states) {
        for (const command of spec.commands) {
          const rule = ruleFor(from, command)
          if (rule === null) continue
          rules.push({
            from,
            command,
            to: rule.to,
            guard: rule.guard?.name ?? null,
            events: rule.events,
          })
        }
      }
      return {
        name: spec.name,
        initial: spec.initial,
        states: spec.states,
        commands: spec.commands,
        terminalStates,
        rules,
        events: emitted,
      }
    },
  }
}
