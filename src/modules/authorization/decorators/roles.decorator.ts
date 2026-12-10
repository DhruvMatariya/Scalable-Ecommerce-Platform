import { SetMetadata } from '@nestjs/common';
import { ROLES_KEY } from '../authorization.constants.js';

export const Roles = (...roles: string[]) => SetMetadata(ROLES_KEY, roles);

