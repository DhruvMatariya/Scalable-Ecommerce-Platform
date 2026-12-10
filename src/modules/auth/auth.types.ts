export interface AuthenticatedUser {
  id: string;
  sessionId: string;
  email: string;
  firstName: string;
  lastName: string;
  roles: string[];
  permissions: string[];
}

export interface AccessTokenClaims {
  sub: string;
  sid: string;
}

