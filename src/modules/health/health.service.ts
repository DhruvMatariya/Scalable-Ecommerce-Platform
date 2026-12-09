import { Injectable } from '@nestjs/common';

@Injectable()
export class HealthService {
  check() {
    return {
      status: 'ok',
      service: 'CommerceScale',
      timestamp: new Date().toISOString(),
    };
  }
}