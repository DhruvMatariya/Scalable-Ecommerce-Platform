import { SetMetadata } from '@nestjs/common';
import type { ArcjetRule } from 'arcjet';
import { ARCJET_RULES } from './arcjet.constants.js';

/** Attach additional Arcjet rules to a controller or route. */
export const ArcjetRules = (...rules: (ArcjetRule | readonly ArcjetRule[])[]) =>
  SetMetadata(ARCJET_RULES, rules.flat());

