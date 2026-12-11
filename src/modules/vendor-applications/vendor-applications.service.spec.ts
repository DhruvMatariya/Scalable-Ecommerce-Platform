import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../lib/database/prisma.service.js';
import { VendorApplicationsService } from './vendor-applications.service.js';

const application = {
  id: 'application-id',
  status: 'SUBMITTED',
  submittedAt: new Date('2026-12-11T00:00:00.000Z'),
  businessName: 'Example Shop',
  displayName: null,
  businessType: 'Retail',
  registrationNumber: null,
  contactEmail: 'owner@example.com',
  contactPhone: '+1 555 0100',
  websiteUrl: null,
  addressLine1: '1 Main Street',
  addressLine2: null,
  city: 'Example City',
  region: 'Example Region',
  postalCode: '12345',
  countryCode: 'US',
};

function knownError(code: string, target: unknown) {
  return new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code,
    clientVersion: '7.10.1',
    meta: { target },
  });
}

describe('VendorApplicationsService', () => {
  it('creates a submitted snapshot using the authenticated applicant ID', async () => {
    const create = vi.fn().mockResolvedValue(application);
    const service = await createService({ vendorApplication: { create } });

    await expect(service.service.submit('authenticated-user-id', applicationInput())).resolves.toEqual(application);
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        applicantUserId: 'authenticated-user-id',
        status: 'SUBMITTED',
      }),
      select: expect.objectContaining({ id: true, submittedAt: true, businessName: true }),
    }));
    await service.module.close();
  });

  it('maps only the pending application unique constraint to 409', async () => {
    const create = vi.fn().mockRejectedValue(knownError('P2002', 'VendorApplication_one_pending_per_applicant_key'));
    const service = await createService({ vendorApplication: { create } });
    await expect(service.service.submit('user-id', applicationInput())).rejects.toBeInstanceOf(ConflictException);
    await service.module.close();
  });

  it('does not map unrelated Prisma unique violations to 409', async () => {
    const error = knownError('P2002', ['businessName']);
    const create = vi.fn().mockRejectedValue(error);
    const service = await createService({ vendorApplication: { create } });
    await expect(service.service.submit('user-id', applicationInput())).rejects.toBe(error);
    await service.module.close();
  });

  it('allows a new submission when only rejected history exists', async () => {
    const create = vi.fn().mockResolvedValue(application);
    const service = await createService({ vendorApplication: { create } });
    await expect(service.service.submit('user-id', applicationInput())).resolves.toEqual(application);
    expect(create).toHaveBeenCalledTimes(1);
    await service.module.close();
  });

  it('scopes list reads by applicant and applies cursor ordering and limit', async () => {
    const findFirst = vi.fn().mockResolvedValue({ id: 'cursor-id' });
    const findMany = vi.fn().mockResolvedValue([application, { ...application, id: 'extra-id' }]);
    const service = await createService({ vendorApplication: { findFirst, findMany } });

    await expect(service.service.list('authenticated-user-id', { cursor: 'cursor-id', limit: 1 }))
      .resolves.toEqual({ items: [application], nextCursor: 'application-id' });
    expect(findFirst).toHaveBeenCalledWith({
      where: { id: 'cursor-id', applicantUserId: 'authenticated-user-id' },
      select: { id: true },
    });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { applicantUserId: 'authenticated-user-id' },
      cursor: { id: 'cursor-id' },
      skip: 1,
      take: 2,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }));
    await service.module.close();
  });

  it('rejects cursors belonging to another applicant', async () => {
    const service = await createService({
      vendorApplication: { findFirst: vi.fn().mockResolvedValue(null) },
    });
    await expect(service.service.list('user-id', { cursor: 'foreign-id', limit: 20 }))
      .rejects.toBeInstanceOf(BadRequestException);
    await service.module.close();
  });

  it('returns 404 when the requested application does not belong to the user', async () => {
    const findFirst = vi.fn().mockResolvedValue(null);
    const service = await createService({ vendorApplication: { findFirst } });
    await expect(service.service.findOne('authenticated-user-id', 'foreign-application-id'))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'foreign-application-id', applicantUserId: 'authenticated-user-id' },
    }));
    await service.module.close();
  });
});

function applicationInput() {
  return {
    businessName: 'Example Shop', businessType: 'Retail', contactEmail: 'owner@example.com',
    contactPhone: '+1 555 0100', addressLine1: '1 Main Street', city: 'Example City',
    region: 'Example Region', postalCode: '12345', countryCode: 'US',
  } as any;
}

async function createService(prisma: Record<string, unknown>) {
  const module = await Test.createTestingModule({
    providers: [VendorApplicationsService, { provide: PrismaService, useValue: prisma }],
  }).compile();
  return { module, service: module.get(VendorApplicationsService) };
}
