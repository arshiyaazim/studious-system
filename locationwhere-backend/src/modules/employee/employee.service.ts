import bcrypt from 'bcryptjs';
import prisma from '../../config/database';
import { sendSMS } from '../../utils/sms';
import {
  buildPlaceholderEmail,
  generateNextEmployeeCode,
  generatePassword,
  normalizePhoneNumber,
  parseOnboardingSms
} from './employee.utils';

const APK_DOWNLOAD_URL =
  process.env.APK_DOWNLOAD_URL || 'https://locationwhere.iamazim.com/downloads/app-debug.apk';
const ADMIN_ONBOARDING_PHONE =
  process.env.ADMIN_ONBOARDING_PHONE || '01880446111';

const sanitizeEmployee = (employee: any) => ({
  ...employee,
  password: undefined
});

const reconcileRegistrationStatuses = async (employees: any[]) => {
  const mismatchedEmployees = employees.filter((employee) => {
    const expectedStatus = employee.deviceInfo ? 'REGISTERED' : 'UNREGISTERED';
    return employee.registrationStatus !== expectedStatus;
  });

  if (mismatchedEmployees.length > 0) {
    await prisma.$transaction(
      mismatchedEmployees.map((employee) =>
        prisma.employee.update({
          where: { id: employee.id },
          data: { registrationStatus: employee.deviceInfo ? 'REGISTERED' : 'UNREGISTERED' }
        })
      )
    );
  }

  return employees.map((employee) => ({
    ...sanitizeEmployee(employee),
    registrationStatus: employee.deviceInfo ? 'REGISTERED' : employee.registrationStatus
  }));
};

const createEmployeeRecord = async (
  employeeData: any,
  options: { generateEmployeeCode?: boolean } = {}
) => {
  const normalizedPhone = normalizePhoneNumber(employeeData.phone);
  const plaintextPassword = employeeData.password?.trim() || generatePassword();
  const hashedPassword = await bcrypt.hash(plaintextPassword, 10);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const employeeCode = options.generateEmployeeCode
      ? await generateNextEmployeeCode()
      : employeeData.employeeCode?.trim();

    if (!employeeCode) {
      throw new Error('Employee code is required');
    }

    const email = employeeData.email?.trim() || buildPlaceholderEmail(employeeCode);

    try {
      const employee = await prisma.employee.create({
        data: {
          employeeCode,
          fullName: employeeData.fullName.trim(),
          email,
          phone: normalizedPhone,
          password: hashedPassword,
          branchId: employeeData.branchId || null,
          department: employeeData.department || null,
          designation: employeeData.designation || null,
          isActive: employeeData.isActive ?? true,
          registrationStatus: employeeData.registrationStatus || 'UNREGISTERED'
        },
        include: { deviceInfo: true }
      });

      return {
        employee: sanitizeEmployee(employee),
        generatedPassword: plaintextPassword
      };
    } catch (error: any) {
      if (error?.code === 'P2002' && options.generateEmployeeCode) {
        continue;
      }
      throw error;
    }
  }

  throw new Error('Failed to allocate a unique employee code');
};

export const getAllEmployees = async (filters: any) => {
  const { page = 1, limit = 20, branchId, search, status } = filters;
  const skip = (Number(page) - 1) * Number(limit);

  const where: any = {};
  if (branchId) where.branchId = branchId;
  if (status === 'active') where.isActive = true;
  if (status === 'inactive') where.isActive = false;
  if (status === 'registered') where.registrationStatus = 'REGISTERED';
  if (status === 'unregistered') where.registrationStatus = 'UNREGISTERED';
  if (search) {
    where.OR = [
      { fullName: { contains: search, mode: 'insensitive' } },
      { employeeCode: { contains: search, mode: 'insensitive' } },
      { phone: { contains: search } }
    ];
  }

  const [data, total] = await Promise.all([
    prisma.employee.findMany({
      where,
      skip,
      take: Number(limit),
      include: { deviceInfo: true },
      orderBy: { createdAt: 'desc' }
    }),
    prisma.employee.count({ where })
  ]);

  const reconciledData = await reconcileRegistrationStatuses(data);
  return { data: reconciledData, total, page: Number(page) };
};

export const createEmployee = async (employeeData: any) => {
  if (!employeeData.fullName?.trim()) {
    throw new Error('Full name is required');
  }
  if (!employeeData.phone?.trim()) {
    throw new Error('Phone is required');
  }

  const result = await createEmployeeRecord(employeeData, {
    generateEmployeeCode: !employeeData.employeeCode?.trim()
  });
  return {
    ...result,
    generatedPassword: employeeData.password?.trim() ? undefined : result.generatedPassword
  };
};

export const updateEmployee = async (id: string, employeeData: any) => {
  const normalizedPhone = employeeData.phone ? normalizePhoneNumber(employeeData.phone) : undefined;
  const employee = await prisma.employee.update({
    where: { id },
    data: {
      ...(employeeData.fullName !== undefined ? { fullName: employeeData.fullName.trim() } : {}),
      ...(employeeData.employeeCode !== undefined ? { employeeCode: employeeData.employeeCode.trim() } : {}),
      ...(employeeData.phone !== undefined ? { phone: normalizedPhone } : {}),
      ...(employeeData.email !== undefined
        ? { email: employeeData.email?.trim() || null }
        : {}),
      ...(employeeData.branchId !== undefined ? { branchId: employeeData.branchId || null } : {}),
      ...(employeeData.department !== undefined ? { department: employeeData.department || null } : {}),
      ...(employeeData.designation !== undefined ? { designation: employeeData.designation || null } : {}),
      ...(employeeData.isActive !== undefined ? { isActive: employeeData.isActive } : {})
    },
    include: { deviceInfo: true }
  });

  return sanitizeEmployee(employee);
};

export const deleteEmployee = async (id: string) => {
  const employee = await prisma.employee.findUnique({
    where: { id },
    select: { id: true, employeeCode: true }
  });

  if (!employee) {
    throw new Error('Employee not found');
  }

  await prisma.$transaction([
    prisma.locationLog.deleteMany({ where: { employeeId: id } }),
    prisma.geofenceAlert.deleteMany({ where: { employeeId: id } }),
    prisma.simChangeLog.deleteMany({ where: { employeeId: id } }),
    prisma.callLog.deleteMany({ where: { employeeId: id } }),
    prisma.remoteCommand.deleteMany({ where: { employeeId: id } }),
    prisma.alert.deleteMany({ where: { employeeId: id } }),
    prisma.deviceInfo.deleteMany({ where: { employeeId: id } }),
    prisma.employee.delete({ where: { id } })
  ]);

  return { id: employee.id, employeeCode: employee.employeeCode };
};

export const changePassword = async (id: string, password: string) => {
  if (!password?.trim() || password.trim().length < 6) {
    throw new Error('Password must be at least 6 characters');
  }

  await prisma.employee.update({
    where: { id },
    data: { password: await bcrypt.hash(password.trim(), 10) }
  });

  return { id };
};

export const regeneratePassword = async (id: string) => {
  const generatedPassword = generatePassword();

  const employee = await prisma.employee.update({
    where: { id },
    data: { password: await bcrypt.hash(generatedPassword, 10) },
    select: {
      id: true,
      employeeCode: true,
      fullName: true,
      phone: true
    }
  });

  return {
    employee,
    generatedPassword
  };
};

/**
 * Process SMS onboarding request from Android gateway
 * Returns replyTo + replyMessage for the Android app to send SMS via SmsManager
 * Does NOT call sendSMS() - the Android app sends SMS directly from phone SIM
 */
export const processSmsOnboarding = async (payload: any) => {
  const recipient = normalizePhoneNumber(
    payload.to || payload.recipient || payload.msisdn || payload.destination || ''
  );
  const sender = normalizePhoneNumber(
    payload.from || payload.sender || payload.originator || payload.source || ''
  );
  const message = payload.body || payload.message || payload.text || payload.sms || '';

  // Case 4: Check if recipient is the configured onboarding number
  if (recipient !== ADMIN_ONBOARDING_PHONE) {
    return {
      status: 'ignored'
    };
  }

  // Case 3: Parse and validate SMS format
  let parseResult;
  try {
    parseResult = parseOnboardingSms(message);
  } catch (error) {
    return {
      status: 'invalid_format',
      replyTo: sender,
      replyMessage: 'Invalid format. Please send: ID: <number> <name>'
    };
  }

  const { phone, fullName } = parseResult;

  // Check if employee already exists (Case 2)
  const existingEmployee = await prisma.employee.findUnique({
    where: { phone }
  });

  if (existingEmployee) {
    return {
      status: 'duplicate',
      employeeCode: existingEmployee.employeeCode,
      employeePhone: phone,
      replyTo: phone,   // remind the employee of their existing code
      replyMessage: `এই নম্বরটি ইতিমধ্যে নিবন্ধিত। ID: ${existingEmployee.employeeCode}`
    };
  }

  // Case 1: Create new employee
  const result = await createEmployeeRecord(
    {
      fullName,
      phone,
      registrationStatus: 'UNREGISTERED'
    },
    { generateEmployeeCode: true }
  );

  return {
    status: 'created',
    employeeCode: result.employee.employeeCode,
    employeePhone: phone,     // the new employee's phone (from SMS body "ID: xxx Name")
    replyTo: phone,           // APK goes to the NEW employee, not the admin sender
    replyMessage: `স্বাগতম ${fullName}!\nID: ${result.employee.employeeCode}\nPass: ${result.generatedPassword}\nApp ডাউনলোড: ${APK_DOWNLOAD_URL}`
  };
};

export const handleOnboardingSms = async (payload: any) => {
  const recipient = normalizePhoneNumber(
    payload.to || payload.recipient || payload.msisdn || payload.destination || ''
  );
  const sender = normalizePhoneNumber(
    payload.from || payload.sender || payload.originator || payload.source || ''
  );
  const message = payload.body || payload.message || payload.text || payload.sms || '';

  if (recipient !== ADMIN_ONBOARDING_PHONE) {
    throw new Error('SMS recipient is not the configured onboarding number');
  }

  const { phone, fullName } = parseOnboardingSms(message);
  const result = await createEmployeeRecord(
    {
      fullName,
      phone,
      registrationStatus: 'UNREGISTERED'
    },
    { generateEmployeeCode: true }
  );

  const responseMessage = [
    `Location_Where onboarding`,
    `APK: ${APK_DOWNLOAD_URL}`,
    `ID: ${result.employee.employeeCode}`,
    `Password: ${result.generatedPassword}`
  ].join('\n');

  await sendSMS(phone, responseMessage);

  return {
    employee: result.employee,
    generatedPassword: result.generatedPassword,
    sender,
    recipient
  };
};

export const updateConsent = async (
  id: string,
  consentData: { consentSigned: boolean; consentDate: Date }
) => {
  return prisma.employee.update({
    where: { id },
    data: consentData
  });
};
