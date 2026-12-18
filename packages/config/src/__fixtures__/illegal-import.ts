// DELIBERATE BOUNDARY VIOLATION — do not "fix" this file.
//
// boundaries.test.ts lints this fixture and asserts that ESLint reports an error. It is
// the proof that the ADR-002 module boundary is mechanically enforced rather than merely
// documented. If this file ever lints clean, the guard has silently stopped working and
// the monolith has started rotting into a ball of mud.
//
// @ts-nocheck — the imported packages do not exist yet at M0; only the lint rule matters.

// `config` is layer 0 and may import nothing. Both of these must be reported.
import { something } from '@nexus/db'
import { other } from '@nexus/ai/retrieval'

export const violation = [something, other]
