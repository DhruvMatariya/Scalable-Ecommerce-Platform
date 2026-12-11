import { describe, expect, it } from 'vitest';
import {
  assertCleanupMarker,
  assertCleanupSchemaOwnership,
  connectionRoleDiagnostics,
  findExternalDependencies,
  findUnexpectedApplicationSchemas,
} from './vendor-postgres-preflight.mjs';

describe('Vendor PostgreSQL preflight policy', () => {
  it('allows ppg only when its exact approved owner is verified', () => {
    expect(findUnexpectedApplicationSchemas([{ name: 'ppg', owner: 'postgres' }])).toEqual([]);
    expect(findUnexpectedApplicationSchemas([{ name: 'ppg', owner: 'app_user' }])).toEqual([
      { name: 'ppg', owner: 'app_user' },
    ]);
  });

  it('rejects ppg-like and all other unexpected schemas', () => {
    const schemas = [
      { name: 'ppg_custom', owner: 'postgres' },
      { name: 'ppg', owner: null },
      { name: 'public_app', owner: 'app_user' },
    ];
    expect(findUnexpectedApplicationSchemas(schemas)).toEqual(schemas);
  });

  it('reports URL, login, and effective roles independently without asserting target identity', () => {
    expect(connectionRoleDiagnostics('url_login', 'session_login', 'effective_role')).toEqual({
      urlUsername: 'url_login',
      sessionUser: 'session_login',
      currentUser: 'effective_role',
      urlMatchesSessionUser: false,
      sessionMatchesCurrentUser: false,
    });
    expect(connectionRoleDiagnostics('url_login', 'url_login', 'effective_role'))
      .toMatchObject({ urlMatchesSessionUser: true, sessionMatchesCurrentUser: false });
  });

  it('accepts only internally owned TOAST dependencies from this schema', () => {
    const internalToast = {
      dependentCatalog: 'pg_class',
      dependencyType: 'i',
      dependentNamespace: 99,
      referencedObjectOid: 201,
      toastSchema: 'pg_toast',
      toastParentOid: 42,
      toastParentRelationOid: 201,
    };
    expect(findExternalDependencies([internalToast], 42)).toEqual([]);
    expect(findExternalDependencies([{ ...internalToast, toastParentOid: 43 }], 42)).toHaveLength(1);
  });

  it('rejects genuine external dependencies', () => {
    expect(findExternalDependencies([{
      dependentCatalog: 'pg_class',
      dependencyType: 'n',
      dependentNamespace: 100,
      referencedObjectOid: 201,
      toastSchema: null,
      toastParentOid: null,
      toastParentRelationOid: null,
    }], 42)).toHaveLength(1);
  });

  it('rejects incorrect schema ownership and marker values', () => {
    const schema = {
      schemaCreated: true,
      schemaName: 'commercescale_vendor_test_0123456789abcdef0123456789abcdef',
      expectedName: 'commercescale_vendor_test_0123456789abcdef0123456789abcdef',
    };
    expect(() => assertCleanupSchemaOwnership({ ...schema, ownerMatches: false })).toThrow(/owner/);
    expect(() => assertCleanupSchemaOwnership({ ...schema, ownerMatches: true })).not.toThrow();
    expect(() => assertCleanupMarker(true, [{ marker: 'wrong-marker' }], 'expected-marker')).toThrow(/marker/);
    expect(() => assertCleanupMarker(true, [{ marker: 'expected-marker' }], 'expected-marker')).not.toThrow();
  });
});
