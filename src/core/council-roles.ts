import { SAFE_ID_RE } from '../constants.js';
import type { Config, CouncilRoles } from '../types.js';

export interface RoleOptions {
  chair?: string;
  answerOnly?: string;
}

// Validate saved settings too. A stale name must never silently select a
// different recipient or grant an extra ballot.
export function councilRoles(
  config: Config,
  members: string[],
  opts: RoleOptions,
  defaults: CouncilRoles = {},
): CouncilRoles {
  if (
    members.length < 3 ||
    members.length > 12 ||
    new Set(members).size !== members.length
  )
    throw new Error('Choose 3–12 distinct members for a peer council.');
  const chair = opts.chair ?? defaults.chair;
  if (
    chair !== undefined &&
    chair !== 'host' &&
    chair !== 'none' &&
    (!SAFE_ID_RE.test(chair) || !Object.hasOwn(config.tools, chair))
  )
    throw new Error('Choose a configured chair profile, host or none.');
  const answerOnly =
    opts.answerOnly === undefined
      ? (defaults.answerOnly ?? [])
      : opts.answerOnly.split(',').map((id) => id.trim());
  if (
    new Set(answerOnly).size !== answerOnly.length ||
    answerOnly.some((id) => !SAFE_ID_RE.test(id) || !members.includes(id))
  )
    throw new Error(
      '--answer-only requires distinct IDs from the selected authors.',
    );
  if (chair && !['host', 'none'].includes(chair) && answerOnly.includes(chair))
    throw new Error('An answer-only profile cannot chair the council.');
  if (members.length - answerOnly.length < 2)
    throw new Error('At least two voting members must remain.');
  return {
    ...(chair && chair !== 'none' && { chair }),
    ...(answerOnly.length > 0 && { answerOnly }),
  };
}

export function groupRoles(config: Config, group?: string): CouncilRoles {
  const names =
    group
      ?.split(',')
      .map((s) => s.trim())
      .filter(Boolean) ?? [];
  const configured = names.filter((name) =>
    Object.hasOwn(config.councils ?? {}, name),
  );
  if (!configured.length) return {};
  if (names.length > 1)
    throw new Error(
      'Select one group with saved council roles, or use --tools with explicit roles.',
    );
  return config.councils![configured[0]];
}
