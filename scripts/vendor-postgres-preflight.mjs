export const approvedProviderSchema = Object.freeze({ name: 'ppg', owner: 'postgres' });

export function findUnexpectedApplicationSchemas(schemas) {
  return schemas.filter(({ name, owner }) =>
    name !== approvedProviderSchema.name || owner !== approvedProviderSchema.owner,
  );
}

export function connectionRoleDiagnostics(urlUsername, sessionUser, currentUser) {
  return {
    urlUsername,
    sessionUser,
    currentUser,
    urlMatchesSessionUser: urlUsername === sessionUser,
    sessionMatchesCurrentUser: sessionUser === currentUser,
  };
}

export function isVerifiedInternalToastDependency(dependency, schemaOid) {
  return dependency.dependentCatalog === 'pg_class'
    && dependency.dependencyType === 'i'
    && dependency.toastSchema === 'pg_toast'
    && dependency.toastParentOid === schemaOid
    && dependency.referencedObjectOid === dependency.toastParentRelationOid;
}

export function findExternalDependencies(dependencies, schemaOid) {
  return dependencies.filter((dependency) =>
    dependency.dependentNamespace !== schemaOid
      && !isVerifiedInternalToastDependency(dependency, schemaOid),
  );
}

export function assertCleanupSchemaOwnership({ schemaCreated, schemaName, expectedName, ownerMatches }) {
  if (!schemaCreated || schemaName !== expectedName || !/^commercescale_vendor_test_[a-f0-9]{32}$/.test(schemaName)) {
    throw new Error('Refusing cleanup because the generated schema name did not match this run.');
  }
  if (ownerMatches !== true) {
    throw new Error('Refusing cleanup because the generated schema owner could not be verified.');
  }
}

export function assertCleanupMarker(markerCreated, markerRows, expectedMarker) {
  if (!markerCreated) {
    throw new Error('Refusing cleanup because the generated schema marker was not confirmed.');
  }
  if (markerRows.length !== 1 || markerRows[0]?.marker !== expectedMarker) {
    throw new Error('Refusing cleanup because the generated schema marker did not match.');
  }
}
