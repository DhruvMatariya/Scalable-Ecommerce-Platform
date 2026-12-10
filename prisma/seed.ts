
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error('DATABASE_URL is not configured.');
}

const adapter = new PrismaPg({
  connectionString: databaseUrl,
});

const prisma = new PrismaClient({ adapter });

const roles = [
  {
    name: 'CUSTOMER',
    description: 'User who browses and purchases products.',
  },
  {
    name: 'SELLER',
    description: 'User who manages a store and sells products.',
  },
  {
    name: 'ADMIN',
    description: 'Platform administrator with full platform access.',
  },
];

const permissions = [
  // Profile and address permissions
  { code: 'profile:read', description: 'View own profile.' },
  { code: 'profile:update', description: 'Update own profile.' },
  { code: 'address:manage', description: 'Manage own delivery addresses.' },

  // Customer permissions
  { code: 'catalog:read', description: 'Browse the product catalog.' },
  { code: 'cart:manage', description: 'Manage own shopping cart.' },
  { code: 'order:create', description: 'Place an order.' },
  { code: 'order:read:own', description: 'View own orders.' },
  { code: 'review:create', description: 'Create product reviews.' },

  // Seller permissions
  { code: 'store:read:own', description: 'View own store.' },
  { code: 'store:update:own', description: 'Update own store.' },
  { code: 'product:create', description: 'Create products.' },
  { code: 'product:read:own', description: 'View own products.' },
  { code: 'product:update:own', description: 'Update own products.' },
  { code: 'product:delete:own', description: 'Delete own products.' },
  { code: 'inventory:manage:own', description: 'Manage own inventory.' },
  { code: 'order:read:seller', description: 'View orders containing own products.' },
  { code: 'order:update:seller', description: 'Update permitted seller order statuses.' },

  // Platform administration permissions
  { code: 'user:read', description: 'View platform users.' },
  { code: 'user:manage', description: 'Manage platform users.' },
  { code: 'seller:approve', description: 'Approve or reject seller applications.' },
  { code: 'product:moderate', description: 'Moderate marketplace products.' },
  { code: 'order:manage', description: 'Manage platform orders.' },
  { code: 'role:manage', description: 'Manage roles.' },
  { code: 'permission:manage', description: 'Manage permissions.' },
  { code: 'platform:settings:manage', description: 'Manage platform settings.' },
];

const rolePermissionMap: Record<string, string[]> = {
  CUSTOMER: [
    'profile:read',
    'profile:update',
    'address:manage',
    'catalog:read',
    'cart:manage',
    'order:create',
    'order:read:own',
    'review:create',
  ],

  SELLER: [
    'profile:read',
    'profile:update',
    'address:manage',
    'catalog:read',
    'store:read:own',
    'store:update:own',
    'product:create',
    'product:read:own',
    'product:update:own',
    'product:delete:own',
    'inventory:manage:own',
    'order:read:seller',
    'order:update:seller',
  ],

  ADMIN: permissions.map((permission) => permission.code),
};


async function main() {
  await prisma.$transaction(
    async (tx) => {
      // 1. Insert roles that don't already exist.
      await tx.role.createMany({
        data: roles,
        skipDuplicates: true,
      });

      // 2. Insert permissions that don't already exist.
      await tx.permission.createMany({
        data: permissions,
        skipDuplicates: true,
      });

      // 3. Fetch role IDs.
      const roleRecords = await tx.role.findMany({
        where: {
          name: {
            in: roles.map((role) => role.name),
          },
        },
      });

      // 4. Fetch permission IDs.
      const permissionRecords = await tx.permission.findMany({
        where: {
          code: {
            in: permissions.map((permission) => permission.code),
          },
        },
      });

      const roleByName = new Map(
        roleRecords.map((role) => [role.name, role.id]),
      );

      const permissionByCode = new Map(
        permissionRecords.map((permission) => [
          permission.code,
          permission.id,
        ]),
      );

      // 5. Prepare role-permission relationships.
      const rolePermissionRecords = Object.entries(
        rolePermissionMap,
      ).flatMap(([roleName, permissionCodes]) => {
        const roleId = roleByName.get(roleName);

        if (!roleId) {
          throw new Error(`Role not found: ${roleName}`);
        }

        return permissionCodes.map((permissionCode) => {
          const permissionId = permissionByCode.get(permissionCode);

          if (!permissionId) {
            throw new Error(
              `Permission not found: ${permissionCode}`,
            );
          }

          return {
            roleId,
            permissionId,
          };
        });
      });

      // 6. Insert relationships without duplicates.
      await tx.rolePermission.createMany({
        data: rolePermissionRecords,
        skipDuplicates: true,
      });

      console.log('RBAC records prepared successfully.');
    },
    {
      maxWait: 10000,
      timeout: 15000,
    },
  );

  console.log('RBAC seeding completed successfully.');
  console.log(`Roles processed: ${roles.length}`);
  console.log(`Permissions processed: ${permissions.length}`);
}

main()
  .catch((error: unknown) => {
    console.error('RBAC seeding failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
