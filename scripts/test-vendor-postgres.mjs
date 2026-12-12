import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parse } from 'dotenv';
import { Pool } from 'pg';
import {
  assertCleanupMarker,
  assertCleanupSchemaOwnership,
  connectionRoleDiagnostics,
  findExternalDependencies,
  findUnexpectedApplicationSchemas,
} from './vendor-postgres-preflight.mjs';
const root = resolve(import.meta.dirname, '..');
const secretFile = resolve(root, '.env.test.local');
const connectionCheckOnly = process.argv.includes('--connection-check-only');
const preflightInspectOnly = process.argv.includes('--preflight-inspect-only');
const cleanupOnly = process.argv.includes('--cleanup-only');
const adminApprovalOnly = process.argv.includes('--admin-approval-only');
const membershipOnly = process.argv.includes('--membership-only');
const explicitCleanupSchema = process.argv.find((arg) => arg.startsWith('--cleanup-schema='))?.slice('--cleanup-schema='.length);
const recordedCleanupSchema = 'commercescale_vendor_test_4bebb0d259494b86b19566838c667723';
const expectedUrlSha256 = '2e1c00999b4b3266ac5b2351b7e4cafc7fb610ff636ef22f50707492b9fefd6b';
const migrationFiles = [
  'prisma/migrations/20261210053834_init_user_auth/migration.sql',
  'prisma/migrations/20261210120000_add_email_verification_tokens/migration.sql',
  'prisma/migrations/20261211120000_add_vendor_store_domain/migration.sql',
  'prisma/migrations/20261211130000_harden_vendor_store_integrity/migration.sql',
];
const markerTable = 'CommerceScaleVendorStoreTest';
const markerValue = 'commercescale-vendor-store-integrity-test-v1';
const retryableSqlStates = new Set(['40001', '40P01']);
const submittedAt = new Date('2025-01-01T00:00:00.000Z');
const decisionAt = new Date('2025-01-02T00:00:00.000Z');
const runId = randomUUID().replaceAll('-', '');
const stopController = new AbortController();
const activeTestClients = new Set();
const activeAdminApprovalRuntimes = new Set();
const activeVendorMembershipRuntimes = new Set();
const destroyedClients = new WeakSet();

let stopRequested = false;
let stopSignal;

function requestStop(signal) {
  if (stopRequested) return;
  stopRequested = true;
  stopSignal = signal;
  process.exitCode = signal === 'SIGINT' ? 130 : 143;
  stopController.abort(new Error(`Shutdown requested by ${signal}.`));
  console.error(`Received ${signal}; stopping new tests and beginning graceful cleanup.`);
}

const handleSigint = () => requestStop('SIGINT');
const handleSigterm = () => requestStop('SIGTERM');
process.on('SIGINT', handleSigint);
process.on('SIGTERM', handleSigterm);

let pool;
let observer;
let schemaName;
let schemaCreated = false;
let markerCreated = false;
let advisoryLockHeld = false;
let failedCases = 0;
let currentPhase = 'target validation';
let currentMigrationBasename;
let currentOperation;

const nodeNetworkErrorCodes = new Set([
  'ETIMEDOUT', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET',
  'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE', 'ERR_INVALID_URL',
  'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID',
]);
const sessionSetupOperations = new Set([
  'set statement_timeout', 'set lock_timeout', 'set idle_in_transaction_session_timeout',
  'set application_name',
]);
const preflightOperations = new Set([
  'acquire_harness_advisory_lock',
  'check_harness_schema_prefix',
  'check_application_schemas',
  'count_public_application_objects',
  'inspect_database_identity',
  'reject_existing_harness_schema',
  'reject_existing_application_schema',
  'reject_public_application_objects',
  'begin_read_only_inspection',
  'inspect_harness_advisory_lock',
  'inspect_harness_schema_prefix',
  'inspect_application_schemas',
  'inspect_public_application_objects',
]);
const safeSyscallCategories = new Map([
  ['connect', 'connect'], ['getaddrinfo', 'dns_lookup'], ['lookup', 'dns_lookup'],
  ['read', 'socket_io'], ['write', 'socket_io'], ['close', 'socket_close'],
]);

const postgresSeverities = new Set([
  'DEBUG', 'DEBUG1', 'DEBUG2', 'DEBUG3', 'DEBUG4', 'DEBUG5',
  'INFO', 'NOTICE', 'WARNING', 'ERROR', 'LOG', 'FATAL', 'PANIC',
]);

function safeErrorFields(error, phase, migrationBasename) {
  const fields = { phase };
  const code = errorCode(error);
  if (code && /^[0-9A-Z]{5}$/.test(code)) {
    fields.sqlstate = code;
  } else if (code && (nodeNetworkErrorCodes.has(code) || /^ERR_(?:TLS|SSL)_[A-Z0-9_]+$/.test(code))) {
    fields.nodeCode = code;
  }
  if (typeof error?.severity === 'string' && postgresSeverities.has(error.severity)) {
    fields.severity = error.severity;
  }
  if (typeof error?.syscall === 'string' && safeSyscallCategories.has(error.syscall)) {
    fields.syscall = safeSyscallCategories.get(error.syscall);
  }
  if (phase === 'initial session setup' && sessionSetupOperations.has(currentOperation)) {
    fields.operation = currentOperation;
  }
  if ((phase === 'database preflight' || phase === 'read-only preflight inspection')
      && preflightOperations.has(currentOperation)) {
    fields.operation = currentOperation;
  }
  if (migrationBasename && basename(migrationBasename) === migrationBasename) {
    fields.migration = migrationBasename;
  }
  return fields;
}

function reportSafeError(error, phase, migrationBasename) {
  const fields = safeErrorFields(error, phase, migrationBasename);
  console.error(`Safe diagnostic: ${JSON.stringify(fields)}`);
}

async function setupInitialSession(client) {
  currentPhase = 'initial session setup';
  const statements = [
    { operation: 'set statement_timeout', sql: "SET statement_timeout = '20000ms'" },
    { operation: 'set lock_timeout', sql: "SET lock_timeout = '15000ms'" },
    { operation: 'set idle_in_transaction_session_timeout', sql: "SET idle_in_transaction_session_timeout = '30000ms'" },
    {
      operation: 'set application_name',
      sql: 'SELECT set_config($1, $2, false)',
      values: ['application_name', applicationName('runner')],
    },
  ];
  for (const { operation, sql, values } of statements) {
    currentOperation = operation;
    await client.query(sql, values);
  }
  currentOperation = undefined;
}

function applicationName(label) {
  return `cs-v-${runId}-${label}`;
}

function throwIfStopping() {
  if (stopRequested) throw new Error(`Stopped after ${stopSignal ?? 'shutdown'} request.`);
}

function quoteIdentifier(value) {
  return `"${value.replaceAll('"', '""')}"`;
}

function errorCode(error) {
  return typeof error?.code === 'string' ? error.code : undefined;
}

function isRetryableTransactionError(error) {
  return retryableSqlStates.has(errorCode(error));
}

function assertSqlState(error, expected) {
  assert.ok(error, 'Expected PostgreSQL to reject the operation.');
  assert.ok(expected.includes(errorCode(error)), `Unexpected SQLSTATE ${errorCode(error) ?? 'unknown'}.`);
}

async function connectTestClient(label = 'client') {
  const client = await pool.connect();
  try {
    await client.query(`SET search_path TO ${quoteIdentifier(schemaName)}`);
    await client.query("SET statement_timeout = '20000ms'");
    await client.query("SET lock_timeout = '15000ms'");
    await client.query("SET idle_in_transaction_session_timeout = '30000ms'");
    await client.query('SELECT set_config($1, $2, false)', ['application_name', applicationName(label)]);
    activeTestClients.add(client);
    return client;
  } catch (error) {
    client.release();
    throw error;
  }
}

function releaseTestClient(client, error) {
  if (!client || !activeTestClients.delete(client)) return;
  client.release(error);
}

async function connectTestClients(labels) {
  const settled = await Promise.allSettled(labels.map((label) => connectTestClient(label)));
  const clients = settled.filter((result) => result.status === 'fulfilled').map((result) => result.value);
  const failed = settled.find((result) => result.status === 'rejected');
  if (failed) {
    clients.forEach(releaseTestClient);
    throw failed.reason;
  }
  return clients;
}

async function rollbackTestClient(client, context) {
  if (!activeTestClients.has(client)) return false;
  try {
    await client.query('ROLLBACK');
    return true;
  } catch (error) {
    failedCases += 1;
    console.error(`${context}: ROLLBACK failed; destroying the PostgreSQL client.`);
    releaseTestClient(client, error);
    return false;
  }
}

async function rollbackAndReleaseTestClient(client, context) {
  if (await rollbackTestClient(client, context)) releaseTestClient(client);
}

async function rollbackAdminForReuse(client, context) {
  if (!client || destroyedClients.has(client)) return false;
  try {
    await client.query('ROLLBACK');
    return true;
  } catch (error) {
    failedCases += 1;
    console.error(`${context}: ROLLBACK failed; destroying the PostgreSQL client.`);
    destroyedClients.add(client);
    client.release(error);
    return false;
  }
}

async function rollbackAndReleaseTestClients(context) {
  const clients = [...activeTestClients];
  for (const client of clients) await rollbackAndReleaseTestClient(client, context);
}

async function begin(client, isolation = 'READ COMMITTED') {
  throwIfStopping();
  assert.ok(['READ COMMITTED', 'REPEATABLE READ'].includes(isolation));
  await client.query(`BEGIN ISOLATION LEVEL ${isolation}`);
}

async function commit(client) {
  throwIfStopping();
  await client.query('COMMIT');
}

async function expectSqlFailure(client, operation, expectedCodes = ['23514']) {
  await client.query('SAVEPOINT vendor_test_expected_failure');
  let failure;
  try {
    await operation();
  } catch (error) {
    failure = error;
  }
  await client.query('ROLLBACK TO SAVEPOINT vendor_test_expected_failure');
  await client.query('RELEASE SAVEPOINT vendor_test_expected_failure');
  assertSqlState(failure, expectedCodes);
}

async function createUser(client, label = 'user') {
  const id = randomUUID();
  const now = new Date();
  await client.query(
    `INSERT INTO "User"
      ("id", "email", "passwordHash", "firstName", "lastName", "status", "emailVerifiedAt", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, 'ACTIVE', $6, $7, $7)`,
    [id, `${id}@${label}.vendor-test.invalid`, 'not-used-by-database-tests', 'Vendor', 'Test', now, now],
  );
  return id;
}

async function createApplication(client, applicantUserId, overrides = {}) {
  const id = randomUUID();
  const now = overrides.submittedAt ?? submittedAt;
  await client.query(
    `INSERT INTO "VendorApplication"
      ("id", "applicantUserId", "status", "businessName", "displayName", "businessType",
       "registrationNumber", "contactEmail", "contactPhone", "websiteUrl", "addressLine1",
       "addressLine2", "city", "region", "postalCode", "countryCode", "submittedAt",
       "createdAt", "updatedAt")
     VALUES ($1, $2, 'SUBMITTED', $3, $4, 'Retail', NULL, $5, '+1-555-0100', NULL,
       '1 Test Way', NULL, 'Test City', 'Test Region', '12345', 'US', $6, $7, $7)`,
    [
      id,
      applicantUserId,
      overrides.businessName ?? 'Test Business LLC',
      overrides.displayName === undefined ? 'Test Shop' : overrides.displayName,
      `${id}@application.vendor-test.invalid`,
      now,
      now,
    ],
  );
  return id;
}

async function approveApplication(client, applicationId, reviewerUserId, options = {}) {
  const status = options.status ?? 'APPROVED';
  const submittedDecisionAt = options.decisionAt ?? decisionAt;
  await client.query(
    `UPDATE "VendorApplication"
     SET "status" = $2, "decisionByUserId" = $3, "decisionAt" = $4,
         "rejectionReason" = $5, "withdrawnAt" = $6, "updatedAt" = $7
     WHERE "id" = $1`,
    [
      applicationId,
      status,
      options.reviewerUserId === undefined ? reviewerUserId : options.reviewerUserId,
      options.decisionAt === undefined ? submittedDecisionAt : options.decisionAt,
      options.rejectionReason ?? null,
      options.withdrawnAt ?? null,
      new Date(),
    ],
  );
}

async function createVendorRow(client, applicationId, overrides = {}) {
  const id = randomUUID();
  const now = new Date();
  await client.query(
    `INSERT INTO "Vendor"
      ("id", "sourceApplicationId", "status", "businessName", "displayName", "businessType",
       "registrationNumber", "contactEmail", "contactPhone", "websiteUrl", "addressLine1",
       "addressLine2", "city", "region", "postalCode", "countryCode", "createdAt", "updatedAt")
     VALUES ($1, $2, 'ACTIVE', 'Test Business LLC', 'Test Shop', 'Retail', NULL, $3,
       '+1-555-0100', NULL, '1 Test Way', NULL, 'Test City', 'Test Region', '12345', 'US', $4, $4)`,
    [id, overrides.sourceApplicationId ?? applicationId, `${id}@vendor.vendor-test.invalid`, now],
  );
  return id;
}

async function createMembership(client, vendorId, userId, role = 'OWNER', status = 'ACTIVE', createdByUserId = null) {
  const id = randomUUID();
  const now = new Date();
  await client.query(
    `INSERT INTO "VendorMembership"
      ("id", "vendorId", "userId", "createdByUserId", "role", "status", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $7)`,
    [id, vendorId, userId, createdByUserId, role, status, now],
  );
  return id;
}

async function createVendorGraph(client, { ownerCount = 1, staffCount = 0, withStore = false } = {}) {
  const applicantId = await createUser(client, 'applicant');
  const reviewerId = await createUser(client, 'reviewer');
  const applicationId = await createApplication(client, applicantId);
  await approveApplication(client, applicationId, reviewerId);
  const vendorId = await createVendorRow(client, applicationId);
  const membershipIds = [];
  const userIds = [];
  for (let i = 0; i < ownerCount; i += 1) {
    const userId = i === 0 ? applicantId : await createUser(client, `owner-${i}`);
    userIds.push(userId);
    membershipIds.push(await createMembership(client, vendorId, userId, 'OWNER', 'ACTIVE', reviewerId));
  }
  for (let i = 0; i < staffCount; i += 1) {
    const userId = await createUser(client, `staff-${i}`);
    userIds.push(userId);
    membershipIds.push(await createMembership(client, vendorId, userId, 'STAFF', 'ACTIVE', reviewerId));
  }
  let storeId;
  if (withStore) {
    storeId = await createStore(client, vendorId, `store-${randomUUID()}`);
  }
  return { applicantId, reviewerId, applicationId, vendorId, membershipIds, userIds, storeId };
}

async function createStore(client, vendorId, slug) {
  const id = randomUUID();
  const now = new Date();
  await client.query(
    `INSERT INTO "Store" ("id", "vendorId", "name", "slug", "status", "createdAt", "updatedAt")
     VALUES ($1, $2, 'Test Store', $3, 'DRAFT', $4, $4)`,
    [id, vendorId, slug, now],
  );
  return id;
}

async function createCommittedVendorGraph(options = {}) {
  const client = await connectTestClient();
  try {
    await begin(client);
    const graph = await createVendorGraph(client, options);
    await client.query('SET CONSTRAINTS ALL IMMEDIATE');
    await commit(client);
    return graph;
  } catch (error) {
    await rollbackTestClient(client, 'Vendor fixture rollback');
    throw error;
  } finally {
    releaseTestClient(client);
  }
}

async function runCase(name, operation) {
  if (stopRequested) {
    console.log(`SKIP ${name} (shutdown requested)`);
    return;
  }
  try {
    await operation();
    console.log(`PASS ${name}`);
  } catch (error) {
    failedCases += 1;
    const safeFields = safeErrorFields(error, 'test case');
    const safeErrorMessages = new Set([
      'Timed out waiting for both approval transactions to block on the application row.',
      'Both approval connections were not visible under their run-specific application names.',
      'Timed out waiting for the expected PostgreSQL lock state.',
    ]);
    if (typeof error?.message === 'string' && (safeErrorMessages.has(error.message)
        || /^Expected HTTP \d{3}, received (?:HTTP \d{3}|no HTTP status)\.$/.test(error.message))) {
      safeFields.errorContext = error.message;
    }
    if (typeof error?.name === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,60}$/.test(error.name)) {
      safeFields.errorName = error.name;
    }
    if (typeof error?.code === 'string' && /^P[0-9]{4}$/.test(error.code)) {
      safeFields.prismaCode = error.code;
    }
    if (typeof error?.meta?.modelName === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,80}$/.test(error.meta.modelName)) {
      safeFields.modelName = error.meta.modelName;
    }
    if (typeof error?.meta?.table === 'string' && /^[A-Za-z0-9_ ."]{1,120}$/.test(error.meta.table)) {
      safeFields.table = error.meta.table;
    }
    if (typeof error?.meta?.code === 'string' && /^\d{5}$/.test(error.meta.code)) {
      safeFields.sqlstate = error.meta.code;
    }
    if (typeof error?.getStatus === 'function' && Number.isInteger(error.getStatus())) {
      safeFields.httpStatus = error.getStatus();
    }
    if (Array.isArray(error?.safeContext)) safeFields.lockObservation = error.safeContext;
    if (['string', 'number', 'boolean'].includes(typeof error?.actual) && ['string', 'number', 'boolean'].includes(typeof error?.expected)) {
      safeFields.assertionValues = { actual: error.actual, expected: error.expected };
    }
    console.error(`FAIL ${name} ${JSON.stringify(safeFields)}`);
  }
}

async function withTransaction(operation, isolation = 'READ COMMITTED') {
  const client = await connectTestClient();
  try {
    await begin(client, isolation);
    return await operation(client);
  } finally {
    await rollbackAndReleaseTestClient(client, 'Transaction fixture cleanup');
  }
}

async function expectCommitFailure(client, expectedCodes = ['23514']) {
  throwIfStopping();
  let failure;
  try {
    await client.query('COMMIT');
  } catch (error) {
    failure = error;
  }
  assertSqlState(failure, expectedCodes);
  await rollbackTestClient(client, 'Expected failed COMMIT cleanup');
}

function makeBarrier(participants, timeoutMs = 10_000) {
  let arrived = 0;
  let release;
  let reject;
  let settled = false;
  const opened = new Promise((resolveBarrier, rejectBarrier) => {
    release = resolveBarrier;
    reject = rejectBarrier;
  });
  const finish = (error) => {
    if (settled) return;
    settled = true;
    clearTimeout(timeout);
    stopController.signal.removeEventListener('abort', abort);
    if (error) reject(error);
    else release();
  };
  const abort = () => finish(new Error('Barrier cancelled by shutdown.'));
  const timeout = setTimeout(() => finish(new Error('Timed out waiting at the transaction barrier.')), timeoutMs);
  stopController.signal.addEventListener('abort', abort, { once: true });
  if (stopController.signal.aborted) abort();
  return async () => {
    throwIfStopping();
    arrived += 1;
    if (arrived === participants) finish();
    await opened;
  };
}

async function waitForBlockedQuery(label, queryFragment, expectedCount = 1) {
  const expectedApplicationName = applicationName(label);
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    throwIfStopping();
    const result = await observer.query(
      `SELECT count(*)::int AS count
       FROM pg_stat_activity
       WHERE application_name = $1
         AND wait_event_type = 'Lock'
         AND query ILIKE $2`,
      [expectedApplicationName, `%${queryFragment}%`],
    );
    if (result.rows[0]?.count >= expectedCount) return;
    await delay(20, undefined, { signal: stopController.signal });
  }
  const diagnostic = await observer.query(
    `SELECT regexp_replace(activity.application_name, '^cs-v-[a-f0-9]{32}-', '') AS label,
            activity.wait_event_type, activity.wait_event, activity.state,
            activity.query ILIKE $2 AS query_matches,
            left(activity.query, 180) AS query_prefix,
            cardinality(pg_blocking_pids(activity.pid)) AS blocker_count,
            ARRAY(
              SELECT regexp_replace(blocker.application_name, '^cs-v-[a-f0-9]{32}-', '')
              FROM unnest(pg_blocking_pids(activity.pid)) AS blocker_pid(pid)
              JOIN pg_stat_activity blocker ON blocker.pid = blocker_pid.pid
            ) AS blockers
     FROM pg_stat_activity activity
     WHERE activity.application_name = $1`,
    [expectedApplicationName, `%${queryFragment}%`],
  );
  const error = new Error('Timed out waiting for the expected PostgreSQL lock state.');
  error.safeContext = diagnostic.rows;
  throw error;
}

async function waitForBlockedByGuardUpdate(waiterLabel, blockerLabel) {
  const waiterApplicationName = applicationName(waiterLabel);
  const blockerApplicationName = applicationName(blockerLabel);
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    throwIfStopping();
    const result = await observer.query(
      `SELECT count(*)::int AS count
       FROM pg_stat_activity waiter
       WHERE waiter.application_name = $1
         AND waiter.wait_event_type = 'Lock'
         AND waiter.query ILIKE '%COMMIT%'
         AND EXISTS (
           SELECT 1
           FROM unnest(pg_blocking_pids(waiter.pid)) AS blocker_pid(pid)
           JOIN pg_stat_activity blocker ON blocker.pid = blocker_pid.pid
           WHERE blocker.application_name = $2
             AND blocker.query ILIKE '%UPDATE "Vendor" SET "membershipInvariantVersion"%'
         )`,
      [waiterApplicationName, blockerApplicationName],
    );
    if (result.rows[0]?.count === 1) return;
    await delay(20, undefined, { signal: stopController.signal });
  }
  throw new Error('Timed out waiting for a transaction to block on the run-specific Vendor guard update.');
}

async function expectLastOwnerChangeRejected(membershipId, updateSql, values = []) {
  const client = await connectTestClient();
  try {
    await begin(client);
    await client.query(updateSql, [membershipId, ...values]);
    await expectCommitFailure(client, ['23514']);
  } finally {
    await rollbackAndReleaseTestClient(client, 'Last-owner assertion cleanup');
  }
}

async function expectTransactionResult(promise) {
  try {
    await promise;
    return { status: 'fulfilled' };
  } catch (error) {
    return { status: 'rejected', error };
  }
}

async function bumpVendorGuard(client, vendorId) {
  await client.query(
    `UPDATE "Vendor" SET "membershipInvariantVersion" = "membershipInvariantVersion" + 1 WHERE "id" = $1`,
    [vendorId],
  );
}

async function applyOwnershipTransfer(client, graph, ownerIndex, staffIndex) {
  await client.query(
    `UPDATE "VendorMembership" SET "status" = 'REMOVED' WHERE "id" = $1`,
    [graph.membershipIds[ownerIndex]],
  );
  await client.query(
    `UPDATE "VendorMembership" SET "role" = 'OWNER' WHERE "id" = $1`,
    [graph.membershipIds[staffIndex]],
  );
}

async function runTests() {
  await runCase('application lifecycle and decision metadata constraints', async () => {
    await withTransaction(async (client) => {
      const applicant = await createUser(client, 'lifecycle-applicant');
      const reviewer = await createUser(client, 'lifecycle-reviewer');
      const approvalApp = await createApplication(client, applicant);
      await approveApplication(client, approvalApp, reviewer);
      const vendorId = await createVendorRow(client, approvalApp);
      await createMembership(client, vendorId, applicant, 'OWNER', 'ACTIVE', reviewer);

      const rejectedApp = await createApplication(client, await createUser(client, 'rejected-applicant'));
      await approveApplication(client, rejectedApp, reviewer, {
        status: 'REJECTED',
        rejectionReason: 'Insufficient business documentation',
      });
      const withdrawnApp = await createApplication(client, await createUser(client, 'withdrawn-applicant'));
      await client.query(
        `UPDATE "VendorApplication" SET "status" = 'WITHDRAWN', "withdrawnAt" = $2, "updatedAt" = $2 WHERE "id" = $1`,
        [withdrawnApp, decisionAt],
      );
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      const states = await client.query(
        `SELECT "status" FROM "VendorApplication" WHERE "id" = ANY($1::uuid[]) ORDER BY "status"`,
        [[approvalApp, rejectedApp, withdrawnApp]],
      );
      assert.deepEqual(new Set(states.rows.map(({ status }) => status)), new Set(['APPROVED', 'REJECTED', 'WITHDRAWN']));
    });

    await withTransaction(async (client) => {
      const applicant = await createUser(client, 'invalid-metadata-applicant');
      const reviewer = await createUser(client, 'invalid-metadata-reviewer');
      const app = await createApplication(client, applicant);
      await expectSqlFailure(client, () => approveApplication(client, app, null), ['23514']);
      await expectSqlFailure(client, () => approveApplication(client, app, reviewer, { decisionAt: null }), ['23514']);
      await expectSqlFailure(client, () => approveApplication(client, app, reviewer, { reviewerUserId: applicant }), ['23514']);
      await expectSqlFailure(client, () => client.query(
        `UPDATE "VendorApplication" SET "decisionByUserId" = $2 WHERE "id" = $1`, [app, reviewer],
      ), ['23514']);
      await expectSqlFailure(client, () => client.query(
        `UPDATE "VendorApplication" SET "rejectionReason" = 'premature' WHERE "id" = $1`, [app],
      ), ['23514']);
      await expectSqlFailure(client, () => client.query(
        `UPDATE "VendorApplication" SET "withdrawnAt" = $2 WHERE "id" = $1`, [app, decisionAt],
      ), ['23514']);
      await expectSqlFailure(client, () => approveApplication(client, app, reviewer, {
        status: 'REJECTED', rejectionReason: '   ',
      }), ['23514']);
      await expectSqlFailure(client, () => approveApplication(client, app, reviewer, {
        status: 'REJECTED', rejectionReason: 'Valid reason', reviewerUserId: null,
      }), ['23514']);
      await expectSqlFailure(client, () => approveApplication(client, app, reviewer, {
        status: 'REJECTED', rejectionReason: 'Valid reason', decisionAt: null,
      }), ['23514']);
      await expectSqlFailure(client, () => approveApplication(client, app, reviewer, {
        decisionAt: new Date('2024-12-31T23:59:59.000Z'),
      }), ['23514']);
      await expectSqlFailure(client, () => client.query(
        `UPDATE "VendorApplication" SET "status" = 'WITHDRAWN', "withdrawnAt" = $2, "updatedAt" = $2 WHERE "id" = $1`,
        [app, new Date('2024-12-31T23:59:59.000Z')],
      ), ['23514']);
      await expectSqlFailure(client, () => client.query(
        `UPDATE "VendorApplication" SET "decisionAt" = $2 WHERE "id" = $1`, [app, decisionAt],
      ), ['23514']);
      await expectSqlFailure(client, () => client.query(
        `UPDATE "VendorApplication" SET "status" = 'WITHDRAWN', "decisionByUserId" = $2, "decisionAt" = $3, "rejectionReason" = 'contradictory', "withdrawnAt" = $4, "updatedAt" = $4 WHERE "id" = $1`,
        [app, reviewer, decisionAt, new Date('2025-01-03T00:00:00.000Z')],
      ), ['23514']);
      await expectSqlFailure(client, () => client.query(
        `INSERT INTO "VendorApplication" ("id", "applicantUserId", "status", "businessName", "businessType", "contactEmail", "contactPhone", "addressLine1", "city", "region", "postalCode", "countryCode", "createdAt", "updatedAt")
         VALUES ($1, $2, 'APPROVED', 'Invalid', 'Retail', 'invalid@example.invalid', '1', '1 Test Way', 'Test City', 'Test Region', '12345', 'US', $3, $3)`,
        [randomUUID(), applicant, new Date()],
      ), ['23514']);
    });
  });

  await runCase('application identity and submitted snapshot immutability', async () => {
    await withTransaction(async (client) => {
      const applicant = await createUser(client, 'immutable-applicant');
      const app = await createApplication(client, applicant);
      await expectSqlFailure(client, () => client.query(
        `UPDATE "VendorApplication" SET "id" = $2 WHERE "id" = $1`, [app, randomUUID()],
      ));
      await expectSqlFailure(client, () => client.query(
        `UPDATE "VendorApplication" SET "createdAt" = $2 WHERE "id" = $1`, [app, decisionAt],
      ));
      await expectSqlFailure(client, () => client.query(
        `UPDATE "VendorApplication" SET "businessName" = 'Changed' WHERE "id" = $1`, [app],
      ));
    });

    const graph = await createCommittedVendorGraph();
    await withTransaction(async (client) => {
      await expectSqlFailure(client, () => client.query(
        `UPDATE "VendorApplication" SET "rejectionReason" = 'late edit' WHERE "id" = $1`,
        [graph.applicationId],
      ));
    });
  });

  await runCase('one submitted application per applicant with historical reapplication allowed', async () => {
    await withTransaction(async (client) => {
      const applicant = await createUser(client, 'pending-unique-applicant');
      await createApplication(client, applicant);
      await expectSqlFailure(client, () => createApplication(client, applicant), ['23505']);
      const reviewer = await createUser(client, 'reapplication-reviewer');
      const first = await client.query(`SELECT "id" FROM "VendorApplication" WHERE "applicantUserId" = $1`, [applicant]);
      await client.query(
        `UPDATE "VendorApplication" SET "status" = 'REJECTED', "decisionByUserId" = $2, "decisionAt" = $3, "rejectionReason" = 'Rejected for test', "updatedAt" = $3 WHERE "id" = $1`,
        [first.rows[0].id, reviewer, decisionAt],
      );
      await createApplication(client, applicant);
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
    });
  });

  await runCase('Vendor creation is restricted to approved applications', async () => {
    await withTransaction(async (client) => {
      const applicant = await createUser(client, 'unapproved-applicant');
      const app = await createApplication(client, applicant);
      await expectSqlFailure(client, () => createVendorRow(client, app), ['23514']);
    });
  });

  await runCase('approved application and Vendor must commit together', async () => {
    const client = await connectTestClient();
    try {
      await begin(client);
      const applicant = await createUser(client, 'atomic-applicant');
      const reviewer = await createUser(client, 'atomic-reviewer');
      const app = await createApplication(client, applicant);
      await approveApplication(client, app, reviewer);
      await expectCommitFailure(client, ['23514']);
    } finally {
      await rollbackAndReleaseTestClient(client, 'Application/Vendor atomicity cleanup');
    }
  });

  await runCase('Vendor source application is immutable', async () => {
    const graph = await createCommittedVendorGraph();
    await withTransaction(async (client) => {
      await expectSqlFailure(client, () => client.query(
        `UPDATE "Vendor" SET "sourceApplicationId" = $2 WHERE "id" = $1`,
        [graph.vendorId, randomUUID()],
      ));
      await expectSqlFailure(client, () => createVendorRow(client, graph.applicationId), ['23505']);
    });
  });

  await runCase('Vendor and initial OWNER commit in one transaction', async () => {
    const graph = await createCommittedVendorGraph();
    const result = await pool.query(
      `SELECT count(*)::int AS count FROM ${quoteIdentifier(schemaName)}."VendorMembership"
       WHERE "vendorId" = $1 AND "role" = 'OWNER' AND "status" = 'ACTIVE'`,
      [graph.vendorId],
    );
    assert.equal(result.rows[0].count, 1);
  });

  await runCase('active-owner invariant permits multiple active OWNER memberships', async () => {
    const graph = await createCommittedVendorGraph({ ownerCount: 2 });
    const result = await pool.query(
      `SELECT count(*)::int AS count FROM ${quoteIdentifier(schemaName)}."VendorMembership"
       WHERE "vendorId" = $1 AND "role" = 'OWNER' AND "status" = 'ACTIVE'`,
      [graph.vendorId],
    );
    assert.equal(result.rows[0].count, 2);
  });

  await runCase('Vendor lifecycle status changes preserve an active OWNER', async () => {
    const graph = await createCommittedVendorGraph();
    await withTransaction(async (client) => {
      await client.query(`UPDATE "Vendor" SET "status" = 'SUSPENDED', "updatedAt" = $2 WHERE "id" = $1`, [graph.vendorId, new Date()]);
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
    });
    const owner = await pool.query(
      `SELECT count(*)::int AS count FROM ${quoteIdentifier(schemaName)}."VendorMembership"
       WHERE "vendorId" = $1 AND "role" = 'OWNER' AND "status" = 'ACTIVE'`,
      [graph.vendorId],
    );
    assert.equal(owner.rows[0].count, 1);
  });

  await runCase('Vendor cannot commit without an active OWNER', async () => {
    const client = await connectTestClient();
    try {
      await begin(client);
      const applicant = await createUser(client, 'ownerless-applicant');
      const reviewer = await createUser(client, 'ownerless-reviewer');
      const app = await createApplication(client, applicant);
      await approveApplication(client, app, reviewer);
      await createVendorRow(client, app);
      await expectCommitFailure(client, ['23514']);
    } finally {
      await rollbackAndReleaseTestClient(client, 'Ownerless Vendor cleanup');
    }
  });

  await runCase('last active OWNER removal, demotion, and suspension are rejected', async () => {
    for (const change of [
      { label: 'removal', sql: `UPDATE "VendorMembership" SET "status" = 'REMOVED' WHERE "id" = $1` },
      { label: 'demotion', sql: `UPDATE "VendorMembership" SET "role" = 'STAFF' WHERE "id" = $1` },
      { label: 'suspension', sql: `UPDATE "VendorMembership" SET "status" = 'SUSPENDED' WHERE "id" = $1` },
    ]) {
      const graph = await createCommittedVendorGraph();
      await expectLastOwnerChangeRejected(graph.membershipIds[0], change.sql);
    }
  });

  await runCase('concurrent owner removal is serialized at READ COMMITTED', async () => {
    const graph = await createCommittedVendorGraph({ ownerCount: 2 });
    const labels = ['vendor-owner-rc-a', 'vendor-owner-rc-b'];
    const clients = [];
    try {
      clients.push(...await connectTestClients(labels));
      const barrier = makeBarrier(2);
      await Promise.all(clients.map((client) => begin(client, 'READ COMMITTED')));
      await Promise.all(clients.map((client, index) => client.query(
        `UPDATE "VendorMembership" SET "status" = 'REMOVED' WHERE "id" = $1`,
        [graph.membershipIds[index]],
      )));
      await Promise.all(clients.map(() => barrier()));
      await bumpVendorGuard(clients[0], graph.vendorId);
      const secondCommit = expectTransactionResult(commit(clients[1]));
      await waitForBlockedByGuardUpdate(labels[1], labels[0]);
      await commit(clients[0]);
      const results = [{ status: 'fulfilled' }, await secondCommit];
      assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
      const rejected = results.filter((result) => result.status === 'rejected');
      assert.equal(rejected.length, 1);
      assertSqlState(rejected[0].error, ['23514']);
      const owners = await pool.query(
        `SELECT count(*)::int AS count FROM ${quoteIdentifier(schemaName)}."VendorMembership"
         WHERE "vendorId" = $1 AND "role" = 'OWNER' AND "status" = 'ACTIVE'`,
        [graph.vendorId],
      );
      assert.equal(owners.rows[0].count, 1);
    } finally {
      await Promise.all(clients.map((client) => rollbackAndReleaseTestClient(client, 'READ COMMITTED owner-removal cleanup')));
    }
  });

  await runCase('concurrent owner removal under REPEATABLE READ aborts the stale writer', async () => {
    const graph = await createCommittedVendorGraph({ ownerCount: 2 });
    const clients = [];
    try {
      clients.push(...await connectTestClients(['vendor-owner-rr-a', 'vendor-owner-rr-b']));
      const barrier = makeBarrier(2);
      await Promise.all(clients.map((client) => begin(client, 'REPEATABLE READ')));
      await Promise.all(clients.map((client) => client.query(
        `SELECT count(*) FROM "VendorMembership" WHERE "vendorId" = $1`, [graph.vendorId],
      )));
      await Promise.all(clients.map((client, index) => client.query(
        `UPDATE "VendorMembership" SET "status" = 'REMOVED' WHERE "id" = $1`,
        [graph.membershipIds[index]],
      )));
      await Promise.all(clients.map(() => barrier()));
      const results = await Promise.all(clients.map((client) => expectTransactionResult(commit(client))));
      assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
      const rejected = results.filter((result) => result.status === 'rejected');
      assert.equal(rejected.length, 1);
      assertSqlState(rejected[0].error, ['40001']);
      assert.equal(isRetryableTransactionError(rejected[0].error), true);
      const owners = await pool.query(
        `SELECT count(*)::int AS count FROM ${quoteIdentifier(schemaName)}."VendorMembership"
         WHERE "vendorId" = $1 AND "role" = 'OWNER' AND "status" = 'ACTIVE'`,
        [graph.vendorId],
      );
      assert.equal(owners.rows[0].count, 1);
    } finally {
      await Promise.all(clients.map((client) => rollbackAndReleaseTestClient(client, 'REPEATABLE READ owner-removal cleanup')));
    }
  });

  await runCase('concurrent ownership transfers preserve an active owner', async () => {
    const graph = await createCommittedVendorGraph({ ownerCount: 2, staffCount: 2 });
    const clients = [];
    let first;
    let second;
    try {
      clients.push(...await connectTestClients(['vendor-transfer-first', 'vendor-transfer-second']));
      [first, second] = clients;
      await begin(first);
      await begin(second);
      const barrier = makeBarrier(2);
      await Promise.all([
        applyOwnershipTransfer(first, graph, 0, 2),
        applyOwnershipTransfer(second, graph, 1, 3),
      ]);
      await Promise.all([barrier(), barrier()]);
      await bumpVendorGuard(first, graph.vendorId);
      const secondCommit = expectTransactionResult(commit(second));
      await waitForBlockedByGuardUpdate('vendor-transfer-second', 'vendor-transfer-first');
      await commit(first);
      const secondResult = await secondCommit;
      assert.equal(secondResult.status, 'fulfilled', secondResult.error?.message ?? 'Second transfer should commit.');
      const owners = await pool.query(
        `SELECT count(*)::int AS count FROM ${quoteIdentifier(schemaName)}."VendorMembership"
         WHERE "vendorId" = $1 AND "role" = 'OWNER' AND "status" = 'ACTIVE'`,
        [graph.vendorId],
      );
      assert.equal(owners.rows[0].count, 2);
      const memberships = await pool.query(
        `SELECT "id", "role", "status" FROM ${quoteIdentifier(schemaName)}."VendorMembership"
         WHERE "id" = ANY($1::uuid[])`,
        [[graph.membershipIds[0], graph.membershipIds[1], graph.membershipIds[2], graph.membershipIds[3]]],
      );
      const byId = new Map(memberships.rows.map((membership) => [membership.id, membership]));
      assert.equal(byId.get(graph.membershipIds[0])?.status, 'REMOVED');
      assert.equal(byId.get(graph.membershipIds[1])?.status, 'REMOVED');
      assert.equal(byId.get(graph.membershipIds[2])?.role, 'OWNER');
      assert.equal(byId.get(graph.membershipIds[3])?.role, 'OWNER');
    } finally {
      await Promise.all(clients.map((client) => rollbackAndReleaseTestClient(client, 'Ownership-transfer cleanup')));
    }
  });

  await runCase('Store slug validation and global uniqueness', async () => {
    const firstGraph = await createCommittedVendorGraph();
    const secondGraph = await createCommittedVendorGraph();
    await withTransaction(async (client) => {
      for (const slug of ['Uppercase', '-leading', 'trailing-', 'double--hyphen', 'bad_slug', 'has space']) {
        await expectSqlFailure(client, () => createStore(client, firstGraph.vendorId, slug), ['23514']);
      }
      await createStore(client, firstGraph.vendorId, 'valid-lowercase-slug-123');
      await expectSqlFailure(client, () => createStore(client, firstGraph.vendorId, 'another-valid-slug'), ['23505']);
      await expectSqlFailure(client, () => createStore(client, secondGraph.vendorId, 'valid-lowercase-slug-123'), ['23505']);
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
    });
  });

  await runCase('VendorMembership and Store ownership identities are immutable', async () => {
    const firstGraph = await createCommittedVendorGraph({ withStore: true });
    const secondGraph = await createCommittedVendorGraph({ withStore: true });
    await withTransaction(async (client) => {
      const otherUser = await createUser(client, 'membership-identity-target');
      await expectSqlFailure(client, () => client.query(
        `UPDATE "VendorMembership" SET "vendorId" = $2 WHERE "id" = $1`,
        [firstGraph.membershipIds[0], secondGraph.vendorId],
      ));
      await expectSqlFailure(client, () => client.query(
        `UPDATE "VendorMembership" SET "userId" = $2 WHERE "id" = $1`,
        [firstGraph.membershipIds[0], otherUser],
      ));
      await expectSqlFailure(client, () => client.query(
        `UPDATE "VendorMembership" SET "createdByUserId" = $2 WHERE "id" = $1`,
        [firstGraph.membershipIds[0], otherUser],
      ));
      await expectSqlFailure(client, () => client.query(
        `UPDATE "Store" SET "vendorId" = $2 WHERE "id" = $1`,
        [firstGraph.storeId, secondGraph.vendorId],
      ));
    });
  });

  await runCase('DELETE and TRUNCATE protections preserve Vendor domain history', async () => {
    const graph = await createCommittedVendorGraph({ withStore: true });
    await withTransaction(async (client) => {
      for (const [table, id] of [
        ['VendorApplication', graph.applicationId],
        ['Vendor', graph.vendorId],
        ['VendorMembership', graph.membershipIds[0]],
        ['Store', graph.storeId],
      ]) {
        await expectSqlFailure(client, () => client.query(
          `DELETE FROM ${quoteIdentifier(table)} WHERE "id" = $1`, [id],
        ), ['23514']);
      }
      for (const table of ['VendorApplication', 'Vendor', 'VendorMembership', 'Store']) {
        await expectSqlFailure(client, () => client.query(
          `TRUNCATE TABLE ${quoteIdentifier(table)} CASCADE`,
        ), ['23514']);
      }
    });
  });

  await runCase('deadlock SQLSTATE is retryable and a full ordered retry succeeds', async () => {
    const firstGraph = await createCommittedVendorGraph({ ownerCount: 2, staffCount: 2 });
    const secondGraph = await createCommittedVendorGraph({ ownerCount: 2, staffCount: 2 });
    const labels = ['vendor-deadlock-first', 'vendor-deadlock-second'];
    const clients = [];
    let firstCommit;
    let secondCommit;
    try {
      clients.push(...await connectTestClients(labels));
      const [first, second] = clients;
      await begin(first);
      await begin(second);
      const firstPlan = [
        { graph: firstGraph, ownerIndex: 0, staffIndex: 2 },
        { graph: secondGraph, ownerIndex: 0, staffIndex: 2 },
      ];
      const secondPlan = [
        { graph: secondGraph, ownerIndex: 1, staffIndex: 3 },
        { graph: firstGraph, ownerIndex: 1, staffIndex: 3 },
      ];
      for (const plan of firstPlan) await applyOwnershipTransfer(first, plan.graph, plan.ownerIndex, plan.staffIndex);
      for (const plan of secondPlan) await applyOwnershipTransfer(second, plan.graph, plan.ownerIndex, plan.staffIndex);

      // Deliberately hold opposite first guard rows so the deferred owner checks
      // complete a real PostgreSQL lock cycle at COMMIT.
      await bumpVendorGuard(first, firstGraph.vendorId);
      await bumpVendorGuard(second, secondGraph.vendorId);
      const barrier = makeBarrier(2);
      await Promise.all([barrier(), barrier()]);

      firstCommit = expectTransactionResult(commit(first));
      await waitForBlockedQuery(labels[0], 'COMMIT');
      secondCommit = expectTransactionResult(commit(second));
      const results = await Promise.all([firstCommit, secondCommit]);
      const rejected = results.flatMap((result, index) => result.status === 'rejected'
        ? [{ client: clients[index], plan: index === 0 ? firstPlan : secondPlan, error: result.error }]
        : []);
      const fulfilled = results.filter((result) => result.status === 'fulfilled');
      assert.equal(fulfilled.length, 1);
      assert.equal(rejected.length, 1);
      assertSqlState(rejected[0].error, ['40P01']);
      assert.equal(isRetryableTransactionError(rejected[0].error), true);
      assert.equal(isRetryableTransactionError({ code: '23514' }), false);

      const victim = rejected[0].client;
      const retryPlan = [...rejected[0].plan].sort((a, b) => a.graph.vendorId.localeCompare(b.graph.vendorId));
      if (!await rollbackTestClient(victim, 'Deadlock victim rollback before retry')) {
        throw new Error('Deadlock victim connection could not be safely reset for retry.');
      }

      // Retry the complete failed ownership transfer exactly once, acquiring
      // every affected guard row before membership rows in canonical ID order.
      await begin(victim, 'READ COMMITTED');
      for (const plan of retryPlan) await bumpVendorGuard(victim, plan.graph.vendorId);
      for (const plan of retryPlan) await applyOwnershipTransfer(victim, plan.graph, plan.ownerIndex, plan.staffIndex);
      await commit(victim);

      for (const graph of [firstGraph, secondGraph]) {
        const owners = await pool.query(
          `SELECT count(*)::int AS count FROM ${quoteIdentifier(schemaName)}."VendorMembership"
           WHERE "vendorId" = $1 AND "role" = 'OWNER' AND "status" = 'ACTIVE'`,
          [graph.vendorId],
        );
        assert.equal(owners.rows[0].count, 2);
      }
    } finally {
      await Promise.all(clients.map((client) => rollbackAndReleaseTestClient(client, 'Deadlock test cleanup')));
      if (firstCommit) await firstCommit;
      if (secondCommit) await secondCommit;
    }
  });
}

async function createAdminApprovalRuntime(databaseUrl, label) {
  await import('reflect-metadata');
  const { tsImport } = await import('tsx/esm/api');
  const [{ AdminVendorApplicationsService }, { PrismaService }, { PrismaClient }, { Test }, { PrismaPg }] = await Promise.all([
    tsImport('../src/modules/admin/vendor-applications/admin-vendor-applications.service.ts', import.meta.url),
    tsImport('../src/lib/database/prisma.service.js', import.meta.url),
    tsImport('../src/generated/prisma/client.ts', import.meta.url),
    import('@nestjs/testing'),
    import('@prisma/adapter-pg'),
  ]);
  // tsx/esbuild does not emit TypeScript's legacy design:paramtypes metadata.
  Reflect.defineMetadata('design:paramtypes', [PrismaService], AdminVendorApplicationsService);

  const adapterPool = new Pool({
    connectionString: databaseUrl,
    max: 1,
    application_name: applicationName(label),
    options: `-c search_path=${schemaName}`,
    connectionTimeoutMillis: 10_000,
    query_timeout: 20_000,
    statement_timeout: 20_000,
    lock_timeout: 15_000,
  });
  const prisma = new PrismaClient({ adapter: new PrismaPg(adapterPool, { schema: schemaName }) });
  let testingModule;
  let closed = false;
  const runtime = {
    prisma,
    async close() {
      if (closed) return;
      closed = true;
      activeAdminApprovalRuntimes.delete(runtime);
      await testingModule?.close();
      await prisma.$disconnect();
      await adapterPool.end();
    },
  };

  try {
    await prisma.$connect();
    await prisma.$queryRawUnsafe('SELECT pg_backend_pid() AS pid');
    const schemaProbe = await prisma.$queryRawUnsafe('SELECT current_schema() AS schema');
    assert.equal(schemaProbe[0]?.schema, schemaName, 'Prisma connections must resolve names inside the exact temporary schema.');
    const appNameProbe = await prisma.$queryRawUnsafe('SELECT current_setting($1) AS application_name', 'application_name');
    assert.equal(appNameProbe[0]?.application_name, applicationName(label));
    testingModule = await Test.createTestingModule({
      providers: [
        AdminVendorApplicationsService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();
    runtime.service = testingModule.get(AdminVendorApplicationsService);
    assert.strictEqual(runtime.service.prisma, prisma, 'Nest must inject the isolated Prisma client into the production service.');
    activeAdminApprovalRuntimes.add(runtime);
    return runtime;
  } catch (error) {
    await runtime.close().catch(() => undefined);
    throw error;
  }
}

async function createVendorMembershipRuntime(databaseUrl, label) {
  await import('reflect-metadata');
  const { tsImport } = await import('tsx/esm/api');
  const [{ VendorMembershipsService }, { VendorAuthorizationService }, { PrismaService }, { PrismaClient }, { Test }, { PrismaPg }] = await Promise.all([
    tsImport('../src/modules/vendor-memberships/vendor-memberships.service.ts', import.meta.url),
    tsImport('../src/modules/vendor-memberships/vendor-authorization.service.ts', import.meta.url),
    tsImport('../src/lib/database/prisma.service.js', import.meta.url),
    tsImport('../src/generated/prisma/client.ts', import.meta.url),
    import('@nestjs/testing'),
    import('@prisma/adapter-pg'),
  ]);
  Reflect.defineMetadata('design:paramtypes', [PrismaService, VendorAuthorizationService], VendorMembershipsService);

  const adapterPool = new Pool({
    connectionString: databaseUrl,
    max: 1,
    application_name: applicationName(label),
    options: `-c search_path=${schemaName}`,
    connectionTimeoutMillis: 10_000,
    query_timeout: 20_000,
    statement_timeout: 20_000,
    lock_timeout: 15_000,
  });
  const prisma = new PrismaClient({ adapter: new PrismaPg(adapterPool, { schema: schemaName }) });
  let testingModule;
  let closed = false;
  const runtime = {
    prisma,
    async close() {
      if (closed) return;
      closed = true;
      activeVendorMembershipRuntimes.delete(runtime);
      await testingModule?.close();
      await prisma.$disconnect();
      await adapterPool.end();
    },
  };

  try {
    await prisma.$connect();
    await prisma.$queryRawUnsafe('SELECT pg_backend_pid() AS pid');
    const schemaProbe = await prisma.$queryRawUnsafe('SELECT current_schema() AS schema');
    assert.equal(schemaProbe[0]?.schema, schemaName, 'Prisma connections must resolve names inside the exact temporary schema.');
    const appNameProbe = await prisma.$queryRawUnsafe('SELECT current_setting($1) AS application_name', 'application_name');
    assert.equal(appNameProbe[0]?.application_name, applicationName(label));
    testingModule = await Test.createTestingModule({
      providers: [
        VendorMembershipsService,
        VendorAuthorizationService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();
    runtime.service = testingModule.get(VendorMembershipsService);
    assert.strictEqual(runtime.service.prisma, prisma, 'Nest must inject the isolated Prisma client into the production membership service.');
    activeVendorMembershipRuntimes.add(runtime);
    return runtime;
  } catch (error) {
    await runtime.close().catch(() => undefined);
    throw error;
  }
}

async function closeVendorMembershipRuntimes() {
  for (const runtime of [...activeVendorMembershipRuntimes]) {
    try {
      await runtime.close();
    } catch (error) {
      failedCases += 1;
      reportSafeError(error, 'Vendor membership client shutdown');
    }
  }
}

function serviceActor(id, roles = []) {
  return { id, roles, sessionId: `membership-test-${id}` };
}

async function activeOwnerCount(client, vendorId) {
  const result = await client.query(
    `SELECT count(*)::int AS count FROM ${quoteIdentifier(schemaName)}."VendorMembership"
     WHERE "vendorId" = $1 AND "role" = 'OWNER' AND "status" = 'ACTIVE'`,
    [vendorId],
  );
  return result.rows[0].count;
}

async function expectHttpStatus(operation, expectedStatus) {
  let failure;
  try {
    await operation;
  } catch (error) {
    failure = error;
  }
  assert.ok(failure, `Expected service to reject with HTTP ${expectedStatus}.`);
  assert.equal(failure.getStatus?.(), expectedStatus, `Expected HTTP ${expectedStatus}, received ${failure.getStatus?.() ?? 'no HTTP status'}.`);
  return failure;
}

async function installMembershipRoleFailureTrigger(client, membershipId, role) {
  const suffix = runId.slice(0, 12);
  const functionName = `membership_failure_${suffix}`;
  const triggerName = `membership_failure_${suffix}`;
  const qualifiedFunction = `${quoteIdentifier(schemaName)}.${quoteIdentifier(functionName)}`;
  await client.query(
    `CREATE FUNCTION ${qualifiedFunction}() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN
       IF OLD."id" = ${quoteLiteral(membershipId)}::uuid AND NEW."role" = ${quoteLiteral(role)} THEN
         RAISE EXCEPTION 'controlled membership transfer failure' USING ERRCODE = 'P0001';
       END IF;
       RETURN NEW;
     END;
     $$`,
  );
  try {
    await client.query(
      `CREATE TRIGGER ${quoteIdentifier(triggerName)} BEFORE UPDATE OF "role" ON ${quoteIdentifier(schemaName)}."VendorMembership"
       FOR EACH ROW EXECUTE FUNCTION ${qualifiedFunction}()`,
    );
  } catch (error) {
    await client.query(`DROP FUNCTION ${qualifiedFunction}() RESTRICT`).catch(() => undefined);
    throw error;
  }
  return { functionName, triggerName };
}

async function dropMembershipFailureTrigger(client, names) {
  await client.query(`DROP TRIGGER ${quoteIdentifier(names.triggerName)} ON ${quoteIdentifier(schemaName)}."VendorMembership" RESTRICT`);
  await client.query(`DROP FUNCTION ${quoteIdentifier(schemaName)}.${quoteIdentifier(names.functionName)}() RESTRICT`);
}

async function runVendorMembershipTests(databaseUrl) {
  await runCase('production membership service allows multiple active OWNER memberships', async () => {
    const graph = await createCommittedVendorGraph({ ownerCount: 2 });
    const client = await connectTestClient();
    try {
      assert.equal(await activeOwnerCount(client, graph.vendorId), 2);
    } finally {
      releaseTestClient(client);
    }
  });

  for (const mutation of [
    {
      label: 'removal',
      expectedStatus: 409,
      run: (runtime, graph) => runtime.service.remove(graph.vendorId, graph.membershipIds[0], serviceActor(graph.applicantId)),
    },
    {
      label: 'self-demotion',
      expectedStatus: 403,
      run: (runtime, graph) => runtime.service.changeRole(graph.vendorId, graph.membershipIds[0], serviceActor(graph.applicantId), { role: 'STAFF' }),
    },
    {
      label: 'self-suspension',
      expectedStatus: 403,
      run: (runtime, graph) => runtime.service.suspend(graph.vendorId, graph.membershipIds[0], serviceActor(graph.applicantId)),
    },
  ]) {
    const operationName = mutation.label.replace('self-', '');
    await runCase(mutation.label === 'removal'
      ? 'production membership service maps final OWNER self-removal to conflict'
      : `production membership service blocks OWNER self-${operationName} by policy`, async () => {
      const graph = await createCommittedVendorGraph();
      const runtime = await createVendorMembershipRuntime(databaseUrl, `member-${mutation.label}`);
      const client = await connectTestClient();
      try {
        await expectHttpStatus(mutation.run(runtime, graph), mutation.expectedStatus);
        assert.equal(await activeOwnerCount(client, graph.vendorId), 1);
      } finally {
        await runtime.close();
        releaseTestClient(client);
      }
    });
  }

  await runCase('production membership service serializes concurrent owner removals', async () => {
    const graph = await createCommittedVendorGraph({ ownerCount: 2 });
    const blocker = await connectTestClient('member-remove-blocker');
    const first = await createVendorMembershipRuntime(databaseUrl, 'member-remove-a');
    const second = await createVendorMembershipRuntime(databaseUrl, 'member-remove-b');
    try {
      await begin(blocker);
      await bumpVendorGuard(blocker, graph.vendorId);
      const barrier = makeBarrier(2);
      const operations = [
        Promise.resolve().then(async () => { await barrier(); return first.service.remove(graph.vendorId, graph.membershipIds[0], serviceActor(graph.userIds[0])); }),
        Promise.resolve().then(async () => { await barrier(); return second.service.remove(graph.vendorId, graph.membershipIds[1], serviceActor(graph.userIds[1])); }),
      ].map((promise) => promise.then((value) => ({ status: 'fulfilled', value }), (error) => ({ status: 'rejected', error })));
      await waitForBlockedQuery('member-remove-a', 'membershipInvariantVersion');
      await waitForBlockedQuery('member-remove-b', 'membershipInvariantVersion');
      await commit(blocker);
      const outcomes = await Promise.all(operations);
      assert.equal(outcomes.filter((outcome) => outcome.status === 'fulfilled').length, 1);
      assert.equal(outcomes.filter((outcome) => outcome.status === 'rejected').length, 1);
      assert.equal(outcomes.find((outcome) => outcome.status === 'rejected').error.getStatus?.(), 409);
      const client = await connectTestClient();
      try { assert.equal(await activeOwnerCount(client, graph.vendorId), 1); }
      finally { releaseTestClient(client); }
    } finally {
      await rollbackAndReleaseTestClient(blocker, 'Concurrent membership removal blocker cleanup');
      await Promise.all([first.close(), second.close()]);
    }
  });

  for (const action of ['demote', 'suspend']) {
    await runCase(`production membership service serializes concurrent OWNER ${action}s`, async () => {
      const graph = await createCommittedVendorGraph({ ownerCount: 2 });
      const blocker = await connectTestClient(`member-${action}-blocker`);
      const first = await createVendorMembershipRuntime(databaseUrl, `member-${action}-a`);
      const second = await createVendorMembershipRuntime(databaseUrl, `member-${action}-b`);
      const apply = action === 'demote'
        ? (runtime, targetId, actorId) => runtime.service.changeRole(graph.vendorId, targetId, serviceActor(actorId), { role: 'STAFF' })
        : (runtime, targetId, actorId) => runtime.service.suspend(graph.vendorId, targetId, serviceActor(actorId));
      try {
        await begin(blocker);
        await bumpVendorGuard(blocker, graph.vendorId);
        const barrier = makeBarrier(2);
        const operations = [
          Promise.resolve().then(async () => { await barrier(); return apply(first, graph.membershipIds[1], graph.userIds[0]); }),
          Promise.resolve().then(async () => { await barrier(); return apply(second, graph.membershipIds[0], graph.userIds[1]); }),
        ].map((promise) => promise.then((value) => ({ status: 'fulfilled', value }), (error) => ({ status: 'rejected', error })));
        await waitForBlockedQuery(`member-${action}-a`, 'membershipInvariantVersion');
        await waitForBlockedQuery(`member-${action}-b`, 'membershipInvariantVersion');
        await commit(blocker);
        const outcomes = await Promise.all(operations);
        assert.equal(outcomes.filter((outcome) => outcome.status === 'fulfilled').length, 1);
        assert.equal(outcomes.filter((outcome) => outcome.status === 'rejected').length, 1);
        assert.equal(await activeOwnerCount(blocker, graph.vendorId), 1);
      } finally {
        await rollbackAndReleaseTestClient(blocker, `Concurrent OWNER ${action} blocker cleanup`);
        await Promise.all([first.close(), second.close()]);
      }
    });
  }

  await runCase('production ownership transfer commits both role changes atomically', async () => {
    const graph = await createCommittedVendorGraph({ ownerCount: 1, staffCount: 1 });
    const runtime = await createVendorMembershipRuntime(databaseUrl, 'member-transfer-success');
    const client = await connectTestClient();
    try {
      const result = await runtime.service.transferOwnership(graph.vendorId, graph.membershipIds[0], serviceActor(graph.applicantId), {
        successorMembershipId: graph.membershipIds[1], previousOwnerRole: 'MANAGER',
      });
      assert.equal(result.previousOwner.role, 'MANAGER');
      assert.equal(result.successor.role, 'OWNER');
      assert.equal(await activeOwnerCount(client, graph.vendorId), 1);
    } finally {
      await runtime.close();
      releaseTestClient(client);
    }
  });

  await runCase('failed production ownership transfer rolls back both role changes', async () => {
    const graph = await createCommittedVendorGraph({ ownerCount: 1, staffCount: 1 });
    const runtime = await createVendorMembershipRuntime(databaseUrl, 'member-transfer-rollback');
    const client = await connectTestClient();
    let trigger;
    try {
      trigger = await installMembershipRoleFailureTrigger(client, graph.membershipIds[0], 'MANAGER');
      await assert.rejects(runtime.service.transferOwnership(graph.vendorId, graph.membershipIds[0], serviceActor(graph.applicantId), {
        successorMembershipId: graph.membershipIds[1], previousOwnerRole: 'MANAGER',
      }));
      const result = await client.query(
        `SELECT "id", "role", "status" FROM ${quoteIdentifier(schemaName)}."VendorMembership"
         WHERE "id" = ANY($1::uuid[])`,
        [[graph.membershipIds[0], graph.membershipIds[1]]],
      );
      const byId = new Map(result.rows.map((row) => [row.id, row]));
      assert.equal(byId.get(graph.membershipIds[0])?.role, 'OWNER');
      assert.equal(byId.get(graph.membershipIds[1])?.role, 'STAFF');
    } finally {
      if (trigger) await dropMembershipFailureTrigger(client, trigger);
      await runtime.close();
      releaseTestClient(client);
    }
  });

  await runCase('production reactivation reuses membership and preserves creator attribution', async () => {
    const graph = await createCommittedVendorGraph({ ownerCount: 1, staffCount: 1 });
    const runtime = await createVendorMembershipRuntime(databaseUrl, 'member-reactivation');
    const client = await connectTestClient();
    try {
      const before = await client.query(`SELECT "id", "createdByUserId" FROM ${quoteIdentifier(schemaName)}."VendorMembership" WHERE "id" = $1`, [graph.membershipIds[1]]);
      await client.query(`UPDATE ${quoteIdentifier(schemaName)}."VendorMembership" SET "status" = 'REMOVED' WHERE "id" = $1`, [graph.membershipIds[1]]);
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      await client.query('SET CONSTRAINTS ALL DEFERRED');
      const result = await runtime.service.reactivate(graph.vendorId, graph.membershipIds[1], serviceActor(graph.applicantId), {});
      const after = await client.query(`SELECT "id", "createdByUserId", "role", "status" FROM ${quoteIdentifier(schemaName)}."VendorMembership" WHERE "id" = $1`, [graph.membershipIds[1]]);
      assert.equal(result.id, graph.membershipIds[1]);
      assert.equal(after.rows[0].id, before.rows[0].id);
      assert.equal(after.rows[0].createdByUserId, before.rows[0].createdByUserId);
      assert.equal(after.rows[0].role, 'STAFF');
      assert.equal(after.rows[0].status, 'ACTIVE');
    } finally {
      await runtime.close();
      releaseTestClient(client);
    }
  });

  await runCase('removed OWNER restoration requires explicit OWNER confirmation', async () => {
    const graph = await createCommittedVendorGraph({ ownerCount: 2 });
    const runtime = await createVendorMembershipRuntime(databaseUrl, 'member-owner-reactivation');
    const client = await connectTestClient();
    try {
      const formerOwnerId = graph.userIds[1];
      await client.query(`UPDATE ${quoteIdentifier(schemaName)}."VendorMembership" SET "status" = 'REMOVED' WHERE "id" = $1`, [graph.membershipIds[1]]);
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      await client.query('SET CONSTRAINTS ALL DEFERRED');
      await expectHttpStatus(runtime.service.reactivate(graph.vendorId, graph.membershipIds[1], serviceActor(graph.applicantId), {}), 409);
      await runtime.service.reactivate(graph.vendorId, graph.membershipIds[1], serviceActor(graph.applicantId), { confirmOwnerRestore: true });
      const row = await client.query(`SELECT "role", "status" FROM ${quoteIdentifier(schemaName)}."VendorMembership" WHERE "id" = $1`, [graph.membershipIds[1]]);
      assert.deepEqual(row.rows[0], { role: 'OWNER', status: 'ACTIVE' });
      assert.ok(formerOwnerId);
    } finally {
      await runtime.close();
      releaseTestClient(client);
    }
  });

  await runCase('duplicate production membership addition returns conflict', async () => {
    const graph = await createCommittedVendorGraph({ ownerCount: 1, staffCount: 1 });
    const runtime = await createVendorMembershipRuntime(databaseUrl, 'member-duplicate-add');
    try {
      await expectHttpStatus(runtime.service.add(graph.vendorId, serviceActor(graph.applicantId), {
        userId: graph.userIds[1], role: 'STAFF',
      }), 409);
    } finally { await runtime.close(); }
  });

  await runCase('cross-Vendor membership IDs return not found', async () => {
    const firstGraph = await createCommittedVendorGraph({ ownerCount: 1 });
    const secondGraph = await createCommittedVendorGraph({ ownerCount: 1 });
    const runtime = await createVendorMembershipRuntime(databaseUrl, 'member-cross-vendor');
    try {
      await expectHttpStatus(runtime.service.suspend(firstGraph.vendorId, secondGraph.membershipIds[0], serviceActor(firstGraph.applicantId)), 404);
    } finally { await runtime.close(); }
  });

  await runCase('inactive and unverified users cannot be added', async () => {
    const graph = await createCommittedVendorGraph();
    const client = await connectTestClient();
    const runtime = await createVendorMembershipRuntime(databaseUrl, 'member-user-eligibility');
    try {
      const inactiveId = await createUser(client, 'membership-inactive');
      const unverifiedId = await createUser(client, 'membership-unverified');
      await client.query(`UPDATE ${quoteIdentifier(schemaName)}."User" SET "status" = 'SUSPENDED' WHERE "id" = $1`, [inactiveId]);
      await client.query(`UPDATE ${quoteIdentifier(schemaName)}."User" SET "emailVerifiedAt" = NULL WHERE "id" = $1`, [unverifiedId]);
      await expectHttpStatus(runtime.service.add(graph.vendorId, serviceActor(graph.applicantId), { userId: inactiveId, role: 'STAFF' }), 404);
      await expectHttpStatus(runtime.service.add(graph.vendorId, serviceActor(graph.applicantId), { userId: unverifiedId, role: 'STAFF' }), 404);
    } finally {
      await runtime.close();
      releaseTestClient(client);
    }
  });

  await runCase('suspended and closed Vendors block production membership mutations', async () => {
    const graph = await createCommittedVendorGraph();
    const runtime = await createVendorMembershipRuntime(databaseUrl, 'member-vendor-lifecycle');
    const client = await connectTestClient();
    try {
      for (const status of ['SUSPENDED', 'CLOSED']) {
        await client.query(`UPDATE ${quoteIdentifier(schemaName)}."Vendor" SET "status" = $2 WHERE "id" = $1`, [graph.vendorId, status]);
        await client.query('SET CONSTRAINTS ALL IMMEDIATE');
        await client.query('SET CONSTRAINTS ALL DEFERRED');
        const targetId = await createUser(client, `blocked-${status.toLowerCase()}`);
        await expectHttpStatus(runtime.service.add(graph.vendorId, serviceActor(graph.applicantId), { userId: targetId, role: 'STAFF' }), 409);
      }
    } finally {
      await runtime.close();
      releaseTestClient(client);
    }
  });

  await runCase('concurrent additions of the same user serialize and create one row', async () => {
    const graph = await createCommittedVendorGraph({ ownerCount: 2 });
    const blocker = await connectTestClient('member-add-blocker');
    const first = await createVendorMembershipRuntime(databaseUrl, 'member-add-a');
    const second = await createVendorMembershipRuntime(databaseUrl, 'member-add-b');
    try {
      const targetId = await createUser(blocker, 'concurrent-add-target');
      await begin(blocker);
      await bumpVendorGuard(blocker, graph.vendorId);
      const barrier = makeBarrier(2);
      const operations = [
        Promise.resolve().then(async () => { await barrier(); return first.service.add(graph.vendorId, serviceActor(graph.userIds[0]), { userId: targetId, role: 'STAFF' }); }),
        Promise.resolve().then(async () => { await barrier(); return second.service.add(graph.vendorId, serviceActor(graph.userIds[1]), { userId: targetId, role: 'STAFF' }); }),
      ].map((promise) => promise.then((value) => ({ status: 'fulfilled', value }), (error) => ({ status: 'rejected', error })));
      await waitForBlockedQuery('member-add-a', 'membershipInvariantVersion');
      await waitForBlockedQuery('member-add-b', 'membershipInvariantVersion');
      await commit(blocker);
      const outcomes = await Promise.all(operations);
      assert.equal(outcomes.filter((outcome) => outcome.status === 'fulfilled').length, 1);
      assert.equal(outcomes.filter((outcome) => outcome.status === 'rejected').length, 1);
      assert.equal(outcomes.find((outcome) => outcome.status === 'rejected').error.getStatus?.(), 409);
      const count = await blocker.query(`SELECT count(*)::int AS count FROM ${quoteIdentifier(schemaName)}."VendorMembership" WHERE "vendorId" = $1 AND "userId" = $2`, [graph.vendorId, targetId]);
      assert.equal(count.rows[0].count, 1);
    } finally {
      await rollbackAndReleaseTestClient(blocker, 'Concurrent membership add blocker cleanup');
      await Promise.all([first.close(), second.close()]);
    }
  });

  await runCase('concurrent reactivation of one membership yields one success', async () => {
    const graph = await createCommittedVendorGraph({ ownerCount: 2, staffCount: 1 });
    const blocker = await connectTestClient('member-reactivate-blocker');
    const first = await createVendorMembershipRuntime(databaseUrl, 'member-reactivate-a');
    const second = await createVendorMembershipRuntime(databaseUrl, 'member-reactivate-b');
    try {
      await blocker.query(`UPDATE ${quoteIdentifier(schemaName)}."VendorMembership" SET "status" = 'REMOVED' WHERE "id" = $1`, [graph.membershipIds[2]]);
      await blocker.query('SET CONSTRAINTS ALL IMMEDIATE');
      await blocker.query('SET CONSTRAINTS ALL DEFERRED');
      await begin(blocker);
      await bumpVendorGuard(blocker, graph.vendorId);
      const barrier = makeBarrier(2);
      const operations = [
        Promise.resolve().then(async () => { await barrier(); return first.service.reactivate(graph.vendorId, graph.membershipIds[2], serviceActor(graph.userIds[0]), {}); }),
        Promise.resolve().then(async () => { await barrier(); return second.service.reactivate(graph.vendorId, graph.membershipIds[2], serviceActor(graph.userIds[1]), {}); }),
      ].map((promise) => promise.then((value) => ({ status: 'fulfilled', value }), (error) => ({ status: 'rejected', error })));
      await waitForBlockedQuery('member-reactivate-a', 'membershipInvariantVersion');
      await waitForBlockedQuery('member-reactivate-b', 'membershipInvariantVersion');
      await commit(blocker);
      const outcomes = await Promise.all(operations);
      assert.equal(outcomes.filter((outcome) => outcome.status === 'fulfilled').length, 1);
      assert.equal(outcomes.filter((outcome) => outcome.status === 'rejected').length, 1);
      assert.equal(outcomes.find((outcome) => outcome.status === 'rejected').error.getStatus?.(), 409);
    } finally {
      await rollbackAndReleaseTestClient(blocker, 'Concurrent membership reactivation blocker cleanup');
      await Promise.all([first.close(), second.close()]);
    }
  });

  await runCase('manager revocation serializes before a concurrent membership mutation', async () => {
    const graph = await createCommittedVendorGraph({ ownerCount: 1, staffCount: 1 });
    const blocker = await connectTestClient('member-manager-blocker');
    const revoker = await connectTestClient('member-manager-revoker');
    const managerRuntime = await createVendorMembershipRuntime(databaseUrl, 'member-manager-action');
    let revokeCommit;
    let mutation;
    try {
      await begin(blocker);
      const managerId = await createUser(blocker, 'concurrent-manager');
      const targetId = await createUser(blocker, 'manager-add-target');
      const managerMembershipId = await createMembership(blocker, graph.vendorId, managerId, 'MANAGER', 'ACTIVE', graph.applicantId);
      await commit(blocker);

      await begin(blocker);
      await bumpVendorGuard(blocker, graph.vendorId);
      await begin(revoker);
      await revoker.query(`UPDATE ${quoteIdentifier(schemaName)}."VendorMembership" SET "status" = 'REMOVED' WHERE "id" = $1`, [managerMembershipId]);
      revokeCommit = expectTransactionResult(commit(revoker));
      await waitForBlockedByGuardUpdate('member-manager-revoker', 'member-manager-blocker');
      mutation = expectHttpStatus(managerRuntime.service.add(graph.vendorId, serviceActor(managerId), { userId: targetId, role: 'STAFF' }), 403);
      await waitForBlockedQuery('member-manager-action', 'membershipInvariantVersion');
      await commit(blocker);
      await revokeCommit;
      await mutation;
      const added = await blocker.query(`SELECT count(*)::int AS count FROM ${quoteIdentifier(schemaName)}."VendorMembership" WHERE "vendorId" = $1 AND "userId" = $2`, [graph.vendorId, targetId]);
      assert.equal(added.rows[0].count, 0);
    } finally {
      if (mutation) await mutation.catch(() => undefined);
      await rollbackAndReleaseTestClient(blocker, 'Manager revocation blocker cleanup');
      await rollbackAndReleaseTestClient(revoker, 'Manager revocation transaction cleanup');
      if (revokeCommit) await revokeCommit;
      await managerRuntime.close();
    }
  });

  await runCase('concurrent ownership transfers serialize and preserve active owners', async () => {
    const graph = await createCommittedVendorGraph({ ownerCount: 2, staffCount: 2 });
    const blocker = await connectTestClient('member-transfer-blocker');
    const first = await createVendorMembershipRuntime(databaseUrl, 'member-xfer-a');
    const second = await createVendorMembershipRuntime(databaseUrl, 'member-xfer-b');
    try {
      await begin(blocker);
      await bumpVendorGuard(blocker, graph.vendorId);
      const barrier = makeBarrier(2);
      const operations = [
        Promise.resolve().then(async () => { await barrier(); return first.service.transferOwnership(graph.vendorId, graph.membershipIds[0], serviceActor(graph.userIds[0]), { successorMembershipId: graph.membershipIds[2], previousOwnerRole: 'MANAGER' }); }),
        Promise.resolve().then(async () => { await barrier(); return second.service.transferOwnership(graph.vendorId, graph.membershipIds[1], serviceActor(graph.userIds[1]), { successorMembershipId: graph.membershipIds[3], previousOwnerRole: 'MANAGER' }); }),
      ].map((promise) => promise.then((value) => ({ status: 'fulfilled', value }), (error) => ({ status: 'rejected', error })));
      await waitForBlockedQuery('member-xfer-a', 'membershipInvariantVersion');
      await waitForBlockedQuery('member-xfer-b', 'membershipInvariantVersion');
      await commit(blocker);
      const outcomes = await Promise.all(operations);
      assert.equal(outcomes.filter((outcome) => outcome.status === 'fulfilled').length, 2);
      assert.equal(await activeOwnerCount(blocker, graph.vendorId), 2);
    } finally {
      await rollbackAndReleaseTestClient(blocker, 'Concurrent ownership transfer blocker cleanup');
      await Promise.all([first.close(), second.close()]);
    }
  });
}

async function closeAdminApprovalRuntimes() {
  for (const runtime of [...activeAdminApprovalRuntimes]) {
    try {
      await runtime.close();
    } catch (error) {
      failedCases += 1;
      reportSafeError(error, 'admin approval client shutdown');
    }
  }
}

async function createReviewFixture(client, label, displayName = 'Requested Shop') {
  const applicantId = await createUser(client, `${label}-applicant`);
  const reviewerId = await createAuthorizedReviewer(client, `${label}-reviewer`);
  const applicationId = await createApplication(client, applicantId, { displayName });
  return { applicantId, reviewerId, applicationId };
}

async function createAuthorizedReviewer(client, label) {
  const reviewerId = await createUser(client, label);
  const now = new Date();
  await client.query(
    `INSERT INTO "Role" ("id", "name", "description", "createdAt", "updatedAt")
     VALUES ($1, 'ADMIN', 'Admin Vendor Application test reviewer', $2, $2)
     ON CONFLICT ("name") DO NOTHING`,
    [randomUUID(), now],
  );
  await client.query(
    `INSERT INTO "Permission" ("id", "code", "description", "createdAt")
     VALUES ($1, 'seller:approve', 'Admin Vendor Application test approval', $2)
     ON CONFLICT ("code") DO NOTHING`,
    [randomUUID(), now],
  );
  const [role, permission] = await Promise.all([
    client.query('SELECT "id" FROM "Role" WHERE "name" = $1', ['ADMIN']),
    client.query('SELECT "id" FROM "Permission" WHERE "code" = $1', ['seller:approve']),
  ]);
  assert.equal(role.rowCount, 1);
  assert.equal(permission.rowCount, 1);
  await client.query(
    `INSERT INTO "RolePermission" ("roleId", "permissionId") VALUES ($1, $2)
     ON CONFLICT ("roleId", "permissionId") DO NOTHING`,
    [role.rows[0].id, permission.rows[0].id],
  );
  await client.query(
    `INSERT INTO "UserRole" ("userId", "roleId") VALUES ($1, $2)
     ON CONFLICT ("userId", "roleId") DO NOTHING`,
    [reviewerId, role.rows[0].id],
  );
  return reviewerId;
}

async function readApplicationSnapshot(client, applicationId) {
  const result = await client.query(
    `SELECT "id", "applicantUserId", "businessName", "displayName", "businessType",
            "registrationNumber", "contactEmail", "contactPhone", "websiteUrl",
            "addressLine1", "addressLine2", "city", "region", "postalCode", "countryCode", "submittedAt"
     FROM ${quoteIdentifier(schemaName)}."VendorApplication" WHERE "id" = $1`,
    [applicationId],
  );
  return result.rows[0];
}

async function assertApprovalCommitted(client, fixture, expectedDisplayName) {
  const application = await client.query(
    `SELECT "status", "decisionByUserId", "decisionAt", "businessName", "displayName"
     FROM ${quoteIdentifier(schemaName)}."VendorApplication" WHERE "id" = $1`,
    [fixture.applicationId],
  );
  assert.equal(application.rowCount, 1);
  assert.equal(application.rows[0].status, 'APPROVED');
  assert.equal(application.rows[0].decisionByUserId, fixture.reviewerId);
  assert.ok(application.rows[0].decisionAt instanceof Date);

  const vendors = await client.query(
    `SELECT "id", "sourceApplicationId", "businessName", "displayName", "businessType",
            "registrationNumber", "contactEmail", "contactPhone", "websiteUrl", "addressLine1",
            "addressLine2", "city", "region", "postalCode", "countryCode"
     FROM ${quoteIdentifier(schemaName)}."Vendor" WHERE "sourceApplicationId" = $1`,
    [fixture.applicationId],
  );
  assert.equal(vendors.rowCount, 1);
  assert.equal(vendors.rows[0].sourceApplicationId, fixture.applicationId);
  assert.equal(vendors.rows[0].displayName, expectedDisplayName);
  assert.equal(vendors.rows[0].businessName, 'Test Business LLC');

  const memberships = await client.query(
    `SELECT "userId", "createdByUserId", "role", "status"
     FROM ${quoteIdentifier(schemaName)}."VendorMembership" WHERE "vendorId" = $1`,
    [vendors.rows[0].id],
  );
  assert.equal(memberships.rowCount, 1);
  assert.deepEqual(memberships.rows[0], {
    userId: fixture.applicantId,
    createdByUserId: fixture.reviewerId,
    role: 'OWNER',
    status: 'ACTIVE',
  });
  return vendors.rows[0].id;
}

async function installApprovalFailureTrigger(client, { table, applicationId, applicantId, reviewerId }) {
  const suffix = runId.slice(0, 12);
  const functionName = `admin_approval_failure_${suffix}`;
  const triggerName = `admin_approval_failure_${suffix}`;
  const condition = table === 'Vendor'
    ? `NEW."sourceApplicationId" = ${quoteLiteral(applicationId)}::uuid`
    : `NEW."userId" = ${quoteLiteral(applicantId)}::uuid AND NEW."createdByUserId" = ${quoteLiteral(reviewerId)}::uuid`;
  const qualifiedFunction = `${quoteIdentifier(schemaName)}.${quoteIdentifier(functionName)}`;

  await client.query(
    `CREATE FUNCTION ${qualifiedFunction}() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN
       IF ${condition} THEN
         RAISE EXCEPTION 'controlled admin approval test failure' USING ERRCODE = 'P0001';
       END IF;
       RETURN NEW;
     END;
     $$`,
  );
  try {
    await client.query(
      `CREATE TRIGGER ${quoteIdentifier(triggerName)} BEFORE INSERT ON ${quoteIdentifier(schemaName)}.${quoteIdentifier(table)}
       FOR EACH ROW EXECUTE FUNCTION ${qualifiedFunction}()`,
    );
  } catch (error) {
    await client.query(`DROP FUNCTION ${qualifiedFunction}() RESTRICT`).catch(() => undefined);
    throw error;
  }
  return { table, functionName, triggerName };
}

async function dropApprovalFailureTrigger(client, names) {
  const table = `${quoteIdentifier(schemaName)}.${quoteIdentifier(names.table)}`;
  const fn = `${quoteIdentifier(schemaName)}.${quoteIdentifier(names.functionName)}`;
  await client.query(`DROP TRIGGER ${quoteIdentifier(names.triggerName)} ON ${table} RESTRICT`);
  await client.query(`DROP FUNCTION ${fn}() RESTRICT`);
}

async function assertNoApprovalGraph(client, applicationId) {
  const app = await client.query(
    `SELECT "status", "decisionByUserId", "decisionAt", "rejectionReason"
     FROM ${quoteIdentifier(schemaName)}."VendorApplication" WHERE "id" = $1`,
    [applicationId],
  );
  assert.equal(app.rowCount, 1);
  assert.equal(app.rows[0].status, 'SUBMITTED');
  assert.equal(app.rows[0].decisionByUserId, null);
  assert.equal(app.rows[0].decisionAt, null);
  assert.equal(app.rows[0].rejectionReason, null);
  const graph = await client.query(
    `SELECT count(*)::int AS count
     FROM ${quoteIdentifier(schemaName)}."Vendor" v
     LEFT JOIN ${quoteIdentifier(schemaName)}."VendorMembership" m ON m."vendorId" = v."id"
     WHERE v."sourceApplicationId" = $1`,
    [applicationId],
  );
  assert.equal(graph.rows[0].count, 0);
}

async function waitForBlockedApplicationApprovals(waiterLabels, blockerLabel) {
  const waiterNames = waiterLabels.map(applicationName);
  const blockerName = applicationName(blockerLabel);
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    throwIfStopping();
    const result = await observer.query(
      `WITH RECURSIVE blocking_chain(waiter_pid, blocker_pid) AS (
         SELECT waiter.pid, blocking_pid.pid
         FROM pg_stat_activity waiter
         CROSS JOIN LATERAL unnest(pg_blocking_pids(waiter.pid)) AS blocking_pid(pid)
         WHERE waiter.application_name = ANY($1::text[])
         UNION
         SELECT chain.waiter_pid, next_blocker.pid
         FROM blocking_chain chain
         CROSS JOIN LATERAL unnest(pg_blocking_pids(chain.blocker_pid)) AS next_blocker(pid)
       )
       SELECT count(DISTINCT waiter.application_name)::int AS count
       FROM pg_stat_activity waiter
       WHERE waiter.application_name = ANY($1::text[])
         AND waiter.wait_event_type = 'Lock'
         AND EXISTS (
           SELECT 1 FROM blocking_chain chain
           JOIN pg_stat_activity blocker ON blocker.pid = chain.blocker_pid
           WHERE chain.waiter_pid = waiter.pid AND blocker.application_name = $2
         )`,
      [waiterNames, blockerName],
    );
    if (result.rows[0]?.count === waiterNames.length) return;
    await delay(20, undefined, { signal: stopController.signal });
  }
  const snapshot = await observer.query(
    `SELECT regexp_replace(waiter.application_name, '^cs-v-[a-f0-9]{32}-', '') AS waiter_label,
            waiter.wait_event_type, waiter.wait_event,
            ARRAY(
              SELECT regexp_replace(blocker.application_name, '^cs-v-[a-f0-9]{32}-', '')
              FROM unnest(pg_blocking_pids(waiter.pid)) AS blocker_pid(pid)
              JOIN pg_stat_activity blocker ON blocker.pid = blocker_pid.pid
            ) AS blocker_labels
     FROM pg_stat_activity waiter
     WHERE waiter.application_name = ANY($1::text[])
     ORDER BY waiter.application_name`,
    [waiterNames],
  );
  console.error(`Approval lock observation: ${JSON.stringify(snapshot.rows)}`);
  throw new Error('Timed out waiting for both approval transactions to block on the application row.');
}

async function runAdminApprovalTests(databaseUrl) {
  for (const displayName of ['Requested Shop', null]) {
    await runCase(`production approval transaction commits snapshot and OWNER (displayName ${displayName === null ? 'null' : 'set'})`, async () => {
      const client = await connectTestClient('admin-approval-fixture');
      const runtime = await createAdminApprovalRuntime(databaseUrl, `admin-approval-${displayName === null ? 'null' : 'named'}`);
      try {
        const fixture = await createReviewFixture(client, `approve-${displayName === null ? 'null' : 'named'}`, displayName);
        const before = await readApplicationSnapshot(client, fixture.applicationId);
        const result = await runtime.service.approve(fixture.applicationId, fixture.reviewerId);
        const after = await readApplicationSnapshot(client, fixture.applicationId);
        assert.deepEqual(after, before);
        assert.equal(result.application.status, 'APPROVED');
        const vendorId = await assertApprovalCommitted(client, fixture, displayName);
        assert.equal(result.vendorId, vendorId);
      } finally {
        await runtime.close();
        releaseTestClient(client);
      }
    });
  }

  await runCase('production approval rolls back all writes when Vendor insertion fails', async () => {
    const client = await connectTestClient('admin-vendor-failure-fixture');
    const runtime = await createAdminApprovalRuntime(databaseUrl, 'admin-vendor-failure');
    let failureTrigger;
    try {
      const fixture = await createReviewFixture(client, 'vendor-failure');
      failureTrigger = await installApprovalFailureTrigger(client, { table: 'Vendor', ...fixture });
      await assert.rejects(
        runtime.service.approve(fixture.applicationId, fixture.reviewerId),
        (error) => error?.name?.startsWith('PrismaClient') === true,
      );
      await assertNoApprovalGraph(client, fixture.applicationId);
    } finally {
      if (failureTrigger) await dropApprovalFailureTrigger(client, failureTrigger);
      await runtime.close();
      releaseTestClient(client);
    }
  });

  await runCase('production approval rolls back application and Vendor when OWNER insertion fails', async () => {
    const client = await connectTestClient('admin-owner-failure-fixture');
    const runtime = await createAdminApprovalRuntime(databaseUrl, 'admin-owner-failure');
    let failureTrigger;
    try {
      const fixture = await createReviewFixture(client, 'owner-failure');
      failureTrigger = await installApprovalFailureTrigger(client, { table: 'VendorMembership', ...fixture });
      await assert.rejects(
        runtime.service.approve(fixture.applicationId, fixture.reviewerId),
        (error) => error?.name?.startsWith('PrismaClient') === true,
      );
      await assertNoApprovalGraph(client, fixture.applicationId);
    } finally {
      if (failureTrigger) await dropApprovalFailureTrigger(client, failureTrigger);
      await runtime.close();
      releaseTestClient(client);
    }
  });

  await runCase('two production approval transactions serialize on one submitted application', async () => {
    const fixtureClient = await connectTestClient('admin-concurrent-fixture');
    const coordinator = await connectTestClient('admin-coord');
    const firstRuntime = await createAdminApprovalRuntime(databaseUrl, 'admin-approval-a');
    const secondRuntime = await createAdminApprovalRuntime(databaseUrl, 'admin-approval-b');
    let coordinatorOpen = false;
    let approvalPromises;
    try {
      const fixture = await createReviewFixture(fixtureClient, 'concurrent-approval');
      const secondReviewerId = await createAuthorizedReviewer(fixtureClient, 'concurrent-reviewer-two');
      const expectedApplicationNames = ['admin-approval-a', 'admin-approval-b'].map(applicationName).sort();
      const visibleApplicationNames = await observer.query(
        'SELECT application_name FROM pg_stat_activity WHERE application_name = ANY($1::text[]) ORDER BY application_name',
        [expectedApplicationNames],
      );
      if (visibleApplicationNames.rows.length !== expectedApplicationNames.length) {
        throw new Error('Both approval connections were not visible under their run-specific application names.');
      }
      const pids = await Promise.all([
        firstRuntime.prisma.$queryRawUnsafe('SELECT pg_backend_pid() AS pid'),
        secondRuntime.prisma.$queryRawUnsafe('SELECT pg_backend_pid() AS pid'),
      ]);
      assert.notEqual(pids[0][0].pid, pids[1][0].pid);

      await begin(coordinator, 'READ COMMITTED');
      coordinatorOpen = true;
      await coordinator.query(`SELECT "id" FROM "VendorApplication" WHERE "id" = $1 FOR UPDATE`, [fixture.applicationId]);

      const barrier = makeBarrier(2);
      approvalPromises = [
        Promise.resolve()
          .then(async () => { await barrier(); return firstRuntime.service.approve(fixture.applicationId, fixture.reviewerId); })
          .then((value) => ({ status: 'fulfilled', value }), (reason) => ({ status: 'rejected', reason })),
        Promise.resolve()
          .then(async () => { await barrier(); return secondRuntime.service.approve(fixture.applicationId, secondReviewerId); })
          .then((value) => ({ status: 'fulfilled', value }), (reason) => ({ status: 'rejected', reason })),
      ];
      await waitForBlockedApplicationApprovals(['admin-approval-a', 'admin-approval-b'], 'admin-coord');
      await commit(coordinator);
      coordinatorOpen = false;

      const outcomes = await Promise.all(approvalPromises);
      assert.equal(outcomes.filter((outcome) => outcome.status === 'fulfilled').length, 1);
      const rejected = outcomes.filter((outcome) => outcome.status === 'rejected');
      assert.equal(rejected.length, 1);
      assert.equal(rejected[0].reason?.getStatus?.(), 409);

      const app = await fixtureClient.query(
        `SELECT "status", "decisionByUserId", "decisionAt" FROM "VendorApplication" WHERE "id" = $1`,
        [fixture.applicationId],
      );
      assert.equal(app.rows[0].status, 'APPROVED');
      assert.ok(app.rows[0].decisionAt instanceof Date);
      const graph = await fixtureClient.query(
        `SELECT count(DISTINCT v."id")::int AS vendors, count(m."id")::int AS memberships
         FROM ${quoteIdentifier(schemaName)}."Vendor" v
         LEFT JOIN ${quoteIdentifier(schemaName)}."VendorMembership" m ON m."vendorId" = v."id"
         WHERE v."sourceApplicationId" = $1`,
        [fixture.applicationId],
      );
      assert.deepEqual(graph.rows[0], { vendors: 1, memberships: 1 });
    } finally {
      if (coordinatorOpen) await rollbackTestClient(coordinator, 'Admin approval concurrency coordinator rollback');
      if (approvalPromises) await Promise.all(approvalPromises);
      await firstRuntime.close();
      await secondRuntime.close();
      releaseTestClient(coordinator);
      releaseTestClient(fixtureClient);
    }
  });

  await runCase('production rejection records decision without creating Vendor or membership', async () => {
    const client = await connectTestClient('admin-rejection-fixture');
    const runtime = await createAdminApprovalRuntime(databaseUrl, 'admin-rejection');
    try {
      const fixture = await createReviewFixture(client, 'rejection');
      const result = await runtime.service.reject(fixture.applicationId, fixture.reviewerId, 'Insufficient documentation');
      assert.equal(result.status, 'REJECTED');
      const row = await client.query(
        `SELECT "status", "decisionByUserId", "decisionAt", "rejectionReason"
         FROM "VendorApplication" WHERE "id" = $1`,
        [fixture.applicationId],
      );
      assert.equal(row.rows[0].status, 'REJECTED');
      assert.equal(row.rows[0].decisionByUserId, fixture.reviewerId);
      assert.ok(row.rows[0].decisionAt instanceof Date);
      assert.equal(row.rows[0].rejectionReason, 'Insufficient documentation');
      await assertNoVendorOrMembership(client, fixture.applicationId);
    } finally {
      await runtime.close();
      releaseTestClient(client);
    }
  });

  await runCase('rejected application history cannot be approved and creates no Vendor', async () => {
    const client = await connectTestClient('admin-rejected-fixture');
    const runtime = await createAdminApprovalRuntime(databaseUrl, 'admin-rejected');
    try {
      const fixture = await createReviewFixture(client, 'already-rejected');
      await runtime.service.reject(fixture.applicationId, fixture.reviewerId, 'Not eligible');
      await assert.rejects(runtime.service.approve(fixture.applicationId, fixture.reviewerId), (error) => error?.getStatus?.() === 409);
      const row = await client.query(`SELECT "status" FROM "VendorApplication" WHERE "id" = $1`, [fixture.applicationId]);
      assert.equal(row.rows[0].status, 'REJECTED');
      await assertNoVendorOrMembership(client, fixture.applicationId);
    } finally {
      await runtime.close();
      releaseTestClient(client);
    }
  });
}

async function assertNoVendorOrMembership(client, applicationId) {
  const result = await client.query(
    `SELECT count(DISTINCT v."id")::int AS vendors, count(m."id")::int AS memberships
     FROM ${quoteIdentifier(schemaName)}."VendorApplication" a
     LEFT JOIN ${quoteIdentifier(schemaName)}."Vendor" v ON v."sourceApplicationId" = a."id"
     LEFT JOIN ${quoteIdentifier(schemaName)}."VendorMembership" m ON m."vendorId" = v."id"
     WHERE a."id" = $1`,
    [applicationId],
  );
  assert.deepEqual(result.rows[0], { vendors: 0, memberships: 0 });
}

function quoteLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

async function applyMigration(admin, sql, quotedSchema) {
  let transactionOpen = false;
  try {
    throwIfStopping();
    await admin.query('BEGIN');
    transactionOpen = true;
    await admin.query(`SET LOCAL search_path TO ${quotedSchema}`);
    await admin.query("SET LOCAL statement_timeout = '20000ms'");
    await admin.query("SET LOCAL lock_timeout = '15000ms'");
    await admin.query(sql);
    throwIfStopping();
    await admin.query('COMMIT');
    transactionOpen = false;
  } catch (error) {
    if (transactionOpen) await rollbackAdminForReuse(admin, 'Migration transaction cleanup');
    throw error;
  }
}

async function assertNoExternalDependencies(client, schemaOid) {
  const result = await client.query(
    `WITH target_objects(classid, objid) AS (
       SELECT 'pg_namespace'::regclass::oid, $1::oid
       UNION ALL SELECT 'pg_class'::regclass::oid, oid FROM pg_class WHERE relnamespace = $1
       UNION ALL SELECT 'pg_type'::regclass::oid, oid FROM pg_type WHERE typnamespace = $1
       UNION ALL SELECT 'pg_proc'::regclass::oid, oid FROM pg_proc WHERE pronamespace = $1
     ), dependent_objects AS (
       SELECT d.classid, d.objid, d.deptype, d.refclassid, d.refobjid,
         CASE
           WHEN d.classid = 'pg_namespace'::regclass THEN d.objid
           WHEN d.classid = 'pg_class'::regclass THEN (SELECT relnamespace FROM pg_class WHERE oid = d.objid)
           WHEN d.classid = 'pg_type'::regclass THEN (SELECT typnamespace FROM pg_type WHERE oid = d.objid)
           WHEN d.classid = 'pg_proc'::regclass THEN (SELECT pronamespace FROM pg_proc WHERE oid = d.objid)
           WHEN d.classid = 'pg_constraint'::regclass THEN (SELECT connamespace FROM pg_constraint WHERE oid = d.objid)
           WHEN d.classid = 'pg_trigger'::regclass THEN (
             SELECT c.relnamespace FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE t.oid = d.objid
           )
           WHEN d.classid = 'pg_rewrite'::regclass THEN (
             SELECT c.relnamespace FROM pg_rewrite r JOIN pg_class c ON c.oid = r.ev_class WHERE r.oid = d.objid
           )
           WHEN d.classid = 'pg_attrdef'::regclass THEN (
             SELECT c.relnamespace FROM pg_attrdef a JOIN pg_class c ON c.oid = a.adrelid WHERE a.oid = d.objid
           )
           WHEN d.classid = 'pg_policy'::regclass THEN (
             SELECT c.relnamespace FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid WHERE p.oid = d.objid
           )
           WHEN d.classid = 'pg_statistic_ext'::regclass THEN (
             SELECT stxnamespace FROM pg_statistic_ext WHERE oid = d.objid
           )
           ELSE NULL
         END AS dependent_namespace
       FROM pg_depend d
       JOIN target_objects t ON t.classid = d.refclassid AND t.objid = d.refobjid
     )
     SELECT classid::regclass::text AS dependent_catalog,
       objid AS dependent_object_oid,
       deptype AS dependency_type,
       refobjid AS referenced_object_oid,
       dependent_namespace AS dependent_namespace_oid,
       CASE WHEN classid = 'pg_class'::regclass
           AND deptype = 'i'
           AND refclassid = 'pg_class'::regclass
           AND EXISTS (
             SELECT 1
             FROM pg_class parent
             JOIN pg_class toast ON toast.oid = parent.reltoastrelid
             WHERE parent.oid = refobjid
               AND parent.relnamespace = $1::oid
               AND toast.oid = objid
               AND toast.relnamespace = 'pg_toast'::regnamespace
           )
         THEN 'pg_toast'::text ELSE NULL END AS toast_schema,
       CASE WHEN classid = 'pg_class'::regclass
           AND deptype = 'i'
           AND refclassid = 'pg_class'::regclass
           AND EXISTS (
             SELECT 1
             FROM pg_class parent
             JOIN pg_class toast ON toast.oid = parent.reltoastrelid
             WHERE parent.oid = refobjid
               AND parent.relnamespace = $1::oid
               AND toast.oid = objid
               AND toast.relnamespace = 'pg_toast'::regnamespace
           )
         THEN $1::oid ELSE NULL END AS toast_parent_oid,
       CASE WHEN classid = 'pg_class'::regclass
           AND deptype = 'i'
           AND refclassid = 'pg_class'::regclass
           AND EXISTS (
             SELECT 1
             FROM pg_class parent
             JOIN pg_class toast ON toast.oid = parent.reltoastrelid
             WHERE parent.oid = refobjid
               AND parent.relnamespace = $1::oid
               AND toast.oid = objid
               AND toast.relnamespace = 'pg_toast'::regnamespace
           )
         THEN refobjid ELSE NULL END AS toast_parent_relation_oid
     FROM dependent_objects`,
    [schemaOid],
  );
  const dependencies = result.rows.map((row) => ({
    dependentCatalog: row.dependent_catalog,
    dependencyType: row.dependency_type,
    dependentNamespace: row.dependent_namespace_oid,
    referencedObjectOid: row.referenced_object_oid,
    toastSchema: row.toast_schema,
    toastParentOid: row.toast_parent_oid,
    toastParentRelationOid: row.toast_parent_relation_oid,
  }));
  if (findExternalDependencies(dependencies, schemaOid).length !== 0) {
    throw new Error('External objects depend on the generated test schema.');
  }
}

async function dropGeneratedSchemaSafely(client) {
  const expectedName = cleanupOnly ? recordedCleanupSchema : explicitCleanupSchema ?? `commercescale_vendor_test_${runId}`;
  if (!schemaCreated || schemaName !== expectedName || !/^commercescale_vendor_test_[a-f0-9]{32}$/.test(schemaName)) {
    assertCleanupSchemaOwnership({ schemaCreated, schemaName, expectedName, ownerMatches: false });
  }

  const schema = await client.query(
    `SELECT n.oid, n.nspowner = r.oid AS owner_matches
     FROM pg_namespace n CROSS JOIN pg_roles r
     WHERE n.nspname = $1 AND r.rolname = current_user`,
    [schemaName],
  );
  if (schema.rowCount === 0) return;
  if (schema.rowCount !== 1) {
    throw new Error('Refusing cleanup because the generated schema owner could not be verified.');
  }
  assertCleanupSchemaOwnership({ schemaCreated, schemaName, expectedName, ownerMatches: schema.rows[0]?.owner_matches });

  const quotedSchema = quoteIdentifier(schemaName);
  const marker = await client.query(`SELECT "marker" FROM ${quotedSchema}.${quoteIdentifier(markerTable)}`);
  assertCleanupMarker(markerCreated, marker.rows, markerValue);

  await assertNoExternalDependencies(client, schema.rows[0].oid);

  // RESTRICT is intentional throughout. An unrecognized object or external
  // dependency stops cleanup rather than cascading beyond this schema.
  for (const table of [
    'Store', 'VendorMembership', 'Vendor', 'VendorApplication',
    'EmailVerificationToken', 'RefreshToken', 'Session', 'Address',
    'UserRole', 'RolePermission', 'User', 'Role', 'Permission', markerTable,
  ]) {
    await client.query(`DROP TABLE IF EXISTS ${quotedSchema}.${quoteIdentifier(table)} RESTRICT`);
  }
  for (const fn of [
    'prevent_vendor_domain_delete',
    'protect_vendor_application_history',
    'require_approved_vendor_application',
    'require_vendor_for_approved_application',
    'enforce_vendor_active_owner',
    'protect_vendor_membership_identity',
    'protect_store_vendor_identity',
  ]) {
    await client.query(`DROP FUNCTION IF EXISTS ${quotedSchema}.${quoteIdentifier(fn)}() RESTRICT`);
  }
  for (const type of [
    'VendorApplicationStatus', 'VendorStatus', 'VendorMembershipRole',
    'VendorMembershipStatus', 'StoreStatus', 'UserStatus', 'AddressType',
  ]) {
    await client.query(`DROP TYPE IF EXISTS ${quotedSchema}.${quoteIdentifier(type)} RESTRICT`);
  }
  await client.query(`DROP SCHEMA ${quotedSchema} RESTRICT`);
}

async function runRecordedSchemaCleanup(databaseUrl) {
  let cleanupPool;
  let client;
  try {
    cleanupPool = new Pool({
      connectionString: databaseUrl,
      max: 1,
      application_name: applicationName('cleanup-only'),
      connectionTimeoutMillis: 10_000,
      query_timeout: 20_000,
      statement_timeout: 20_000,
    });
    client = await cleanupPool.connect();
    await setupInitialSession(client);
    schemaName = recordedCleanupSchema;
    schemaCreated = true;
    markerCreated = true;
    currentPhase = 'cleanup';
    await client.query("SET statement_timeout = '20000ms'");
    await client.query("SET lock_timeout = '15000ms'");
    await client.query('SELECT set_config($1, $2, false)', ['application_name', applicationName('cleanup')]);
    await dropGeneratedSchemaSafely(client);
    console.log('Recorded temporary Vendor test schema cleaned with RESTRICT-only drops.');
    return true;
  } catch (error) {
    reportSafeError(error, 'cleanup');
    console.error('Recorded temporary Vendor test schema cleanup failed; credentials and connection details were suppressed.');
    return false;
  } finally {
    client?.release();
    await cleanupPool?.end().catch(() => undefined);
  }
}

async function runExplicitSchemaCleanup(databaseUrl, requestedSchema) {
  let cleanupPool;
  let client;
  try {
    if (!/^commercescale_vendor_test_[a-f0-9]{32}$/.test(requestedSchema)) {
      throw new Error('Refusing cleanup because the requested schema name is not an exact generated harness name.');
    }
    cleanupPool = new Pool({
      connectionString: databaseUrl,
      max: 1,
      application_name: applicationName('cleanup-exact'),
      connectionTimeoutMillis: 10_000,
      query_timeout: 20_000,
      statement_timeout: 20_000,
    });
    client = await cleanupPool.connect();
    await setupInitialSession(client);
    schemaName = requestedSchema;
    schemaCreated = true;
    markerCreated = true;
    currentPhase = 'cleanup';
    await client.query("SET statement_timeout = '20000ms'");
    await client.query("SET lock_timeout = '15000ms'");
    await client.query('SELECT set_config($1, $2, false)', ['application_name', applicationName('cleanup')]);
    await dropGeneratedSchemaSafely(client);
    console.log('Exact generated Vendor test schema cleaned with owner, marker, dependency, and RESTRICT checks.');
    return true;
  } catch (error) {
    reportSafeError(error, 'cleanup');
    console.error('Exact Vendor test schema cleanup failed; credentials and connection details were suppressed.');
    return false;
  } finally {
    client?.release();
    await cleanupPool?.end().catch(() => undefined);
  }
}

async function runConnectionCheckOnly(databaseUrl) {
  let checkPool;
  let client;
  let uncertainClientError;
  let poolConstruction = 'NOT RUN';
  let connectionAcquisition = 'NOT RUN';
  let initialSessionSetup = 'NOT RUN';
  let selectOne = 'NOT RUN';
  let poolShutdown = 'NOT RUN';
  let failedOperation;
  let succeeded = false;

  try {
    currentPhase = 'pool construction';
    checkPool = new Pool({
      connectionString: databaseUrl,
      max: 1,
      application_name: applicationName('connection-check'),
      connectionTimeoutMillis: 10_000,
      query_timeout: 25_000,
      statement_timeout: 20_000,
    });
    poolConstruction = 'PASSED';

    currentPhase = 'connection acquisition';
    client = await checkPool.connect();
    connectionAcquisition = 'PASSED';

    await setupInitialSession(client);
    initialSessionSetup = 'PASSED';

    currentPhase = 'SELECT 1';
    currentOperation = undefined;
    const result = await client.query('SELECT 1');
    if (result.rows[0]?.['?column?'] !== 1) {
      throw new Error('connection_check_unexpected_result');
    }
    selectOne = 'PASSED';
    succeeded = true;
  } catch (error) {
    failedOperation = currentOperation;
    if (currentPhase === 'pool construction') poolConstruction = 'FAILED';
    else if (currentPhase === 'connection acquisition') connectionAcquisition = 'FAILED';
    else if (currentPhase === 'initial session setup') initialSessionSetup = 'FAILED';
    else if (currentPhase === 'SELECT 1') selectOne = 'FAILED';
    currentPhase = currentPhase === 'pool construction' ? 'pool construction' : currentPhase;
    reportSafeError(error, currentPhase);
    console.error('Connection-only check failed; database credentials and connection details were suppressed.');
    if (client) uncertainClientError = error;
    succeeded = false;
  } finally {
    if (client) {
      try {
        if (uncertainClientError) client.release(uncertainClientError);
        else client.release();
      } catch (error) {
        succeeded = false;
        reportSafeError(error, 'connection release');
        console.error('Connection release: FAILED.');
      }
    }

    if (checkPool) {
      try {
        currentPhase = 'pool shutdown';
        await checkPool.end();
        poolShutdown = 'PASSED';
      } catch (error) {
        succeeded = false;
        poolShutdown = 'FAILED';
        reportSafeError(error, 'pool shutdown');
      }
    }
  }

  console.log(`Pool construction: ${poolConstruction}`);
  console.log(`Connection acquisition: ${connectionAcquisition}`);
  if (initialSessionSetup === 'FAILED' && failedOperation) {
    console.log(`Initial session setup: FAILED (operation: ${failedOperation})`);
  } else {
    console.log(`Initial session setup: ${initialSessionSetup}`);
  }
  console.log(`SELECT 1: ${selectOne}`);
  console.log(`Pool shutdown: ${poolShutdown}`);
  return succeeded && poolConstruction === 'PASSED'
    && connectionAcquisition === 'PASSED'
    && initialSessionSetup === 'PASSED'
    && selectOne === 'PASSED'
    && poolShutdown === 'PASSED';
}

async function runPreflightInspectionOnly(databaseUrl) {
  let inspectPool;
  let client;
  let transactionOpen = false;
  let rollbackFailure;
  let successful = false;
  const result = {
    advisoryLock: 'UNKNOWN',
    harnessSchemas: 'UNKNOWN',
    applicationSchemas: 'UNKNOWN',
    publicObjects: 'UNKNOWN',
    publicIndexes: 'UNKNOWN',
    databaseName: 'UNKNOWN',
    connectionIdentity: 'UNKNOWN',
    harnessSchemaDetails: [],
  };

  try {
    currentPhase = 'pool construction';
    currentOperation = undefined;
    inspectPool = new Pool({
      connectionString: databaseUrl,
      max: 1,
      application_name: applicationName('preflight-inspection'),
      connectionTimeoutMillis: 10_000,
      query_timeout: 15_000,
      statement_timeout: 10_000,
    });

    currentPhase = 'connection acquisition';
    client = await inspectPool.connect();
    await setupInitialSession(client);

    currentPhase = 'read-only preflight inspection';
    currentOperation = 'begin_read_only_inspection';
    await client.query('BEGIN READ ONLY');
    transactionOpen = true;

    currentOperation = 'inspect_database_identity';
    const identity = await client.query(
      'SELECT current_database() AS database_name, session_user, current_user',
    );
    result.databaseName = identity.rows[0]?.database_name ?? 'UNKNOWN';
    const parsedUrl = new URL(databaseUrl);
    result.connectionIdentity = connectionRoleDiagnostics(
      decodeURIComponent(parsedUrl.username),
      identity.rows[0]?.session_user,
      identity.rows[0]?.current_user,
    );

    currentOperation = 'inspect_harness_advisory_lock';
    const lock = await client.query(
      `SELECT EXISTS (
         SELECT 1 FROM pg_locks
         WHERE locktype = 'advisory'
           AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
           AND classid = 18473::oid AND objid = 21091::oid AND objsubid = 2
           AND granted
       ) AS held`,
    );
    result.advisoryLock = lock.rows[0]?.held === true ? 'HELD' : 'FREE';

    currentOperation = 'inspect_harness_schema_prefix';
    const harnessSchemas = await client.query(
      `SELECT count(*)::int AS count FROM pg_namespace
       WHERE left(nspname, length($1)) = $1`,
      ['commercescale_vendor_test_'],
    );
    result.harnessSchemas = harnessSchemas.rows[0]?.count ?? 'UNKNOWN';

    currentOperation = 'inspect_harness_schema_details';
    const harnessSchemaRows = await client.query(
      `SELECT n.nspname AS name, r.rolname AS owner, n.oid,
              (SELECT count(*)::int FROM pg_class c WHERE c.relnamespace = n.oid) AS object_count,
              EXISTS (SELECT 1 FROM pg_class c WHERE c.relnamespace = n.oid AND c.relname = $2 AND c.relkind IN ('r', 'p')) AS has_marker_table
       FROM pg_namespace n
       LEFT JOIN pg_roles r ON r.oid = n.nspowner
       WHERE left(n.nspname, length($1)) = $1
       ORDER BY n.nspname`,
      ['commercescale_vendor_test_', markerTable],
    );
    for (const row of harnessSchemaRows.rows) {
      let marker = 'MISSING';
      if (row.has_marker_table) {
        const markerResult = await client.query(
          `SELECT "marker" FROM ${quoteIdentifier(row.name)}.${quoteIdentifier(markerTable)}`,
        );
        marker = markerResult.rows.length === 1 ? markerResult.rows[0].marker : 'INVALID_ROW_COUNT';
      }
      result.harnessSchemaDetails.push({ name: row.name, owner: row.owner, objectCount: row.object_count, marker });
    }

    currentOperation = 'inspect_application_schemas';
    const applicationSchemas = await client.query(
      `SELECT n.nspname AS name, r.rolname AS owner
       FROM pg_namespace n
       LEFT JOIN pg_roles r ON r.oid = n.nspowner
       WHERE n.nspname NOT IN ('public', 'information_schema')
         AND left(n.nspname, 3) <> 'pg_'`,
    );
    const unexpectedSchemas = findUnexpectedApplicationSchemas(applicationSchemas.rows);
    result.applicationSchemas = unexpectedSchemas.length;
    const providerSchema = applicationSchemas.rows.find(({ name }) => name === 'ppg');
    result.providerSchema = !providerSchema
      ? 'ppg absent'
      : providerSchema.owner === 'postgres' ? 'ppg owned by postgres' : 'ppg owner mismatch';

    currentOperation = 'inspect_public_application_objects';
    const publicObjects = await client.query(
      `SELECT
         count(*) FILTER (WHERE c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f'))::int AS preflight_count,
         count(*) FILTER (WHERE c.relkind IN ('r', 'p'))::int AS tables,
         count(*) FILTER (WHERE c.relkind IN ('v', 'm'))::int AS views,
         count(*) FILTER (WHERE c.relkind = 'S')::int AS sequences,
         count(*) FILTER (WHERE c.relkind = 'f')::int AS foreign_tables,
         count(*) FILTER (WHERE c.relkind IN ('i', 'I'))::int AS indexes
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public'`,
    );
    result.publicObjects = publicObjects.rows[0]?.preflight_count ?? 'UNKNOWN';
    result.publicIndexes = publicObjects.rows[0]?.indexes ?? 'UNKNOWN';
    result.publicBreakdown = {
      tables: publicObjects.rows[0]?.tables ?? 'UNKNOWN',
      views: publicObjects.rows[0]?.views ?? 'UNKNOWN',
      sequences: publicObjects.rows[0]?.sequences ?? 'UNKNOWN',
      foreignTables: publicObjects.rows[0]?.foreign_tables ?? 'UNKNOWN',
    };
    successful = true;
  } catch (error) {
    reportSafeError(error, currentPhase);
    console.error('Read-only preflight inspection failed; database credentials and connection details were suppressed.');
    process.exitCode = 1;
  } finally {
    if (client) {
      if (transactionOpen) {
        try {
          await client.query('ROLLBACK');
        } catch (error) {
          rollbackFailure = error;
          successful = false;
          process.exitCode = 1;
          reportSafeError(error, 'read-only inspection rollback');
        }
      }
      try {
        client.release(rollbackFailure);
      } catch (error) {
        successful = false;
        process.exitCode = 1;
        reportSafeError(error, 'read-only inspection connection release');
      }
    }
    if (inspectPool) {
      try {
        await inspectPool.end();
      } catch (error) {
        successful = false;
        process.exitCode = 1;
        reportSafeError(error, 'read-only inspection pool shutdown');
      }
    }
  }

  console.log(`Advisory lock: ${result.advisoryLock}`);
  console.log(`Harness-prefixed schemas: ${result.harnessSchemas}`);
  console.log(`Harness schema details: ${JSON.stringify(result.harnessSchemaDetails)}`);
  console.log(`Approved provider schema: ${result.providerSchema ?? 'UNKNOWN'}`);
  console.log(`Non-system application schemas: ${result.applicationSchemas}`);
  console.log(`Public application objects (preflight relkind set): ${result.publicObjects}`);
  console.log(`Public indexes (not counted by preflight): ${result.publicIndexes}`);
  console.log(`Public object breakdown: ${JSON.stringify(result.publicBreakdown ?? { tables: 'UNKNOWN', views: 'UNKNOWN', sequences: 'UNKNOWN', foreignTables: 'UNKNOWN' })}`);
  if (successful) {
    console.log(`Database name: ${result.databaseName}`);
    console.log(`Connection role diagnostics: ${JSON.stringify(result.connectionIdentity)}`);
    console.log(`Preflight advisory-lock condition: ${result.advisoryLock === 'FREE' ? 'PASS' : 'FAIL'}`);
    console.log(`Preflight harness-schema condition: ${result.harnessSchemas === 0 ? 'PASS' : 'FAIL'}`);
    console.log(`Preflight application-schema condition: ${result.applicationSchemas === 0 ? 'PASS' : 'FAIL'}`);
    console.log(`Preflight public-object condition: ${result.publicObjects === 0 ? 'PASS' : 'FAIL'}`);
  }
  return successful;
}

async function main() {
  let databaseUrl;
  try {
    currentPhase = 'target validation';
    const secretFileStats = await stat(secretFile);
    if (!secretFileStats.isFile() || (secretFileStats.mode & 0o077) !== 0 || (secretFileStats.mode & 0o400) === 0) {
      throw new Error('unsafe_secret_file_permissions');
    }
    const parsed = parse(await readFile(secretFile));
    databaseUrl = parsed.DATABASE_URL;
    if (!databaseUrl) throw new Error('missing_target');
    const actualFingerprint = createHash('sha256').update(databaseUrl).digest('hex');
    if (actualFingerprint !== expectedUrlSha256) throw new Error('wrong_target');
  } catch (error) {
    reportSafeError(error, currentPhase);
    if (connectionCheckOnly || preflightInspectOnly) console.error('Target verification: FAILED');
    console.error('Refusing to connect: .env.test.local is missing the reviewed disposable target URL or its target fingerprint does not match.');
    process.exitCode = 1;
    process.off('SIGINT', handleSigint);
    process.off('SIGTERM', handleSigterm);
    return;
  }

  if (stopRequested) {
    process.off('SIGINT', handleSigint);
    process.off('SIGTERM', handleSigterm);
    return;
  }

  if (connectionCheckOnly) {
    console.log('Target verification: PASSED');
    const succeeded = await runConnectionCheckOnly(databaseUrl);
    process.exitCode = succeeded ? 0 : 1;
    return;
  }

  if (preflightInspectOnly) {
    console.log('Target verification: PASSED');
    const succeeded = await runPreflightInspectionOnly(databaseUrl);
    process.exitCode = succeeded ? 0 : 1;
    process.off('SIGINT', handleSigint);
    process.off('SIGTERM', handleSigterm);
    return;
  }

  if (cleanupOnly) {
    const succeeded = await runRecordedSchemaCleanup(databaseUrl);
    process.exitCode = succeeded ? 0 : 1;
    process.off('SIGINT', handleSigint);
    process.off('SIGTERM', handleSigterm);
    return;
  }

  if (explicitCleanupSchema) {
    const succeeded = await runExplicitSchemaCleanup(databaseUrl, explicitCleanupSchema);
    process.exitCode = succeeded ? 0 : 1;
    process.off('SIGINT', handleSigint);
    process.off('SIGTERM', handleSigterm);
    return;
  }

  let admin;
  let cleanupClient;
  try {
    currentPhase = 'pool construction';
    currentOperation = undefined;
    throwIfStopping();
    pool = new Pool({
      connectionString: databaseUrl,
      max: 8,
      application_name: applicationName('pool'),
      connectionTimeoutMillis: 10_000,
      query_timeout: 25_000,
      statement_timeout: 20_000,
    });
    currentPhase = 'pool.connect';
    currentOperation = undefined;
    admin = await pool.connect();
    throwIfStopping();
    await setupInitialSession(admin);
    currentPhase = 'database preflight';
    currentOperation = undefined;
    currentOperation = 'acquire_harness_advisory_lock';
    const lock = await admin.query('SELECT pg_try_advisory_lock($1, $2) AS acquired', [18473, 21091]);
    if (lock.rows[0]?.acquired !== true) throw new Error('another_harness_run_is_active');
    advisoryLockHeld = true;

    currentOperation = 'check_harness_schema_prefix';
    const existingTestSchemas = await admin.query(
      `SELECT 1 FROM pg_namespace WHERE left(nspname, length($1)) = $1 LIMIT 1`,
      ['commercescale_vendor_test_'],
    );
    currentOperation = 'check_application_schemas';
    const existingApplicationSchemas = await admin.query(
      `SELECT n.nspname AS name, r.rolname AS owner
       FROM pg_namespace n
       LEFT JOIN pg_roles r ON r.oid = n.nspowner
       WHERE n.nspname NOT IN ('public', 'information_schema')
         AND left(n.nspname, 3) <> 'pg_'`,
    );
    currentOperation = 'count_public_application_objects';
    const existingPublicObjects = await admin.query(
      `SELECT count(*)::int AS count
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')`,
    );
    currentOperation = 'reject_existing_harness_schema';
    if (existingTestSchemas.rowCount !== 0) {
      throw new Error('target_contains_harness_schema');
    }
    currentOperation = 'reject_existing_application_schema';
    if (findUnexpectedApplicationSchemas(existingApplicationSchemas.rows).length !== 0) {
      throw new Error('target_contains_application_schema');
    }
    currentOperation = 'reject_public_application_objects';
    if (existingPublicObjects.rows[0]?.count !== 0) {
      throw new Error('target_not_empty');
    }
    currentOperation = undefined;

    schemaName = `commercescale_vendor_test_${runId}`;
    const quotedSchema = quoteIdentifier(schemaName);
    // Set cleanup expectations before DDL so an ambiguous connection failure
    // can be reconciled through a fresh connection. Cleanup still requires the
    // exact run name, current ownership, and the committed marker row.
    schemaCreated = true;
    markerCreated = true;

    currentPhase = 'schema creation';
    let schemaSetupOpen = false;
    try {
      throwIfStopping();
      await admin.query('BEGIN');
      schemaSetupOpen = true;
      await admin.query(`CREATE SCHEMA ${quotedSchema}`);
      await admin.query(`SET LOCAL search_path TO ${quotedSchema}`);
      await admin.query(`CREATE TABLE ${quoteIdentifier(markerTable)} ("marker" text PRIMARY KEY)`);
      await admin.query(`INSERT INTO ${quoteIdentifier(markerTable)} ("marker") VALUES ($1)`, [markerValue]);
      throwIfStopping();
      await admin.query('COMMIT');
      schemaSetupOpen = false;
    } catch (error) {
      if (schemaSetupOpen) await rollbackAdminForReuse(admin, 'Schema setup transaction cleanup');
      throw error;
    }

    currentPhase = 'migration execution';
    for (const migration of migrationFiles) {
      currentMigrationBasename = basename(migration);
      const sql = await readFile(resolve(root, migration), 'utf8');
      await applyMigration(admin, sql, quotedSchema);
    }

    currentMigrationBasename = undefined;
    currentPhase = 'observer setup';
    const marker = await admin.query(`SELECT "marker" FROM ${quotedSchema}.${quoteIdentifier(markerTable)}`);
    if (marker.rowCount !== 1 || marker.rows[0]?.marker !== markerValue) {
      throw new Error('test_marker_mismatch');
    }
    const requiredTables = await admin.query(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = $1 AND table_name = ANY($2::text[])`,
      [schemaName, ['User', 'VendorApplication', 'Vendor', 'VendorMembership', 'Store']],
    );
    if (requiredTables.rowCount !== 5) throw new Error('schema_incomplete');

    observer = await pool.connect();
    await observer.query("SET statement_timeout = '3000ms'");
    await observer.query('SELECT set_config($1, $2, false)', ['application_name', applicationName('observer')]);
    console.log('Pinned target accepted; isolated temporary schema initialized.');
    currentPhase = 'test execution';
    if (membershipOnly) await runVendorMembershipTests(databaseUrl);
    else if (adminApprovalOnly) await runAdminApprovalTests(databaseUrl);
    else await runTests();
  } catch (error) {
    failedCases += 1;
    reportSafeError(error, currentPhase, currentMigrationBasename);
    console.error(stopRequested
      ? 'Vendor PostgreSQL harness interrupted; database credentials and connection details were suppressed.'
      : 'Vendor PostgreSQL harness failed; database credentials and connection details were suppressed.');
  } finally {
    currentPhase = 'cleanup';
    await closeAdminApprovalRuntimes();
    await closeVendorMembershipRuntimes();
    await rollbackAndReleaseTestClients('Harness shutdown cleanup');
    observer?.release();
    if (admin && !destroyedClients.has(admin)) {
      await rollbackAdminForReuse(admin, 'Runner transaction cleanup');
    }
    if (schemaCreated) {
        try {
          try {
            cleanupClient = await pool.connect();
          } catch {
            if (!admin || destroyedClients.has(admin)) throw new Error('No safe cleanup connection is available.');
            cleanupClient = admin;
          }
          await cleanupClient.query("SET statement_timeout = '20000ms'");
          await cleanupClient.query("SET lock_timeout = '15000ms'");
          await cleanupClient.query('SELECT set_config($1, $2, false)', ['application_name', applicationName('cleanup')]);
          await dropGeneratedSchemaSafely(cleanupClient);
          schemaCreated = false;
          console.log('Temporary Vendor test schema cleaned with RESTRICT-only drops.');
        } catch (error) {
          failedCases += 1;
          reportSafeError(error, currentPhase);
          console.error('Temporary Vendor test schema cleanup failed; no CASCADE was used. Inspect only the disposable test database before another run.');
        } finally {
          if (cleanupClient && cleanupClient !== admin) cleanupClient.release();
        }
    }
    if (admin && !destroyedClients.has(admin)) {
      if (advisoryLockHeld) {
        await admin.query('SELECT pg_advisory_unlock($1, $2)', [18473, 21091]).catch(() => undefined);
      }
      admin.release();
    }
    await pool?.end().catch(() => {
      failedCases += 1;
      console.error('PostgreSQL pool shutdown failed; database credentials and connection details were suppressed.');
    });
    process.off('SIGINT', handleSigint);
    process.off('SIGTERM', handleSigterm);
  }

  if (failedCases > 0) {
    console.error(`${failedCases} ${membershipOnly ? 'Vendor Membership' : 'Vendor'} PostgreSQL test case(s) failed.`);
    if (!stopRequested) process.exitCode = 1;
  } else if (!stopRequested) {
    console.log(adminApprovalOnly
      ? 'All Admin Vendor Application PostgreSQL approval tests passed.'
      : membershipOnly
        ? 'All Vendor Membership PostgreSQL service tests passed.'
        : 'All Vendor & Store PostgreSQL integrity tests passed.');
  }
}

await main();
