import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { ArcjetNodeRequest } from '@arcjet/node';
import type { ArcjetRule } from 'arcjet';
import { ARCJET_RULES } from './arcjet.constants.js';
import { ArcjetService } from './arcjet.service.js';

@Injectable()
export class ArcjetGuard implements CanActivate {
  constructor(
    private readonly arcjetService: ArcjetService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<ArcjetNodeRequest>();
    const policies = this.reflector.getAllAndOverride<ArcjetRule[]>(ARCJET_RULES, [
      context.getHandler(),
      context.getClass(),
    ]);
    const decision = await this.arcjetService.evaluate(request, policies);

    // Rules start in DRY_RUN, where Arcjet's overall decision is always ALLOW.
    if (!decision?.isDenied()) return true;

    if (decision.reason.isRateLimit()) {
      throw new HttpException('Too many requests', HttpStatus.TOO_MANY_REQUESTS);
    }

    throw new ForbiddenException('Request denied');
  }
}

