import { fleet } from '$lib/data/fleet.js';

export const MAX_PERMIT_BYTES = 4 * 1024 * 1024; // 4MB, Vercel request body limit is ~4.5MB
export const ALLOWED_PERMIT_TYPES = ['image/jpeg', 'image/png', 'application/pdf'];

const MAGIC_BYTES = {
  'image/jpeg': [0xff, 0xd8, 0xff],
  'image/png': [0x89, 0x50, 0x4e, 0x47],
  'application/pdf': [0x25, 0x50, 0x44, 0x46]
};

const EXT_BY_TYPE = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'application/pdf': 'pdf'
};

export function escapeHtml(str) {
  if (typeof str !== 'string') return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function cleanLine(str, maxLength = 200) {
  if (typeof str !== 'string') return '';
  return str
    .replace(/[\r\n]+/g, ' ')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .trim()
    .slice(0, maxLength);
}

export function nowInTrinidad() {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Port_of_Spain',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(now);

  const map = {};
  for (const part of parts) {
    if (part.type !== 'literal') map[part.type] = part.value;
  }

  // "hour" can come back as "24" for midnight in some ICU implementations.
  const hour = Number(map.hour) % 24;
  const minute = Number(map.minute);

  return {
    date: `${map.year}-${map.month}-${map.day}`,
    minutes: hour * 60 + minute
  };
}

function isValidCalendarDate(str) {
  if (typeof str !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(str)) return false;
  const [y, m, d] = str.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return (
    date.getUTCFullYear() === y &&
    date.getUTCMonth() === m - 1 &&
    date.getUTCDate() === d
  );
}

function isValidTime(str) {
  if (typeof str !== 'string' || !/^\d{2}:\d{2}$/.test(str)) return false;
  const [h, m] = str.split(':').map(Number);
  if (h < 8 || h > 18) return false;
  if (h === 18 && m !== 0) return false;
  if (![0, 15, 30, 45].includes(m)) return false;
  return true;
}

function daysBetween(pickupDate, returnDate) {
  const [py, pm, pd] = pickupDate.split('-').map(Number);
  const [ry, rm, rd] = returnDate.split('-').map(Number);
  const pickup = Date.UTC(py, pm - 1, pd);
  const ret = Date.UTC(ry, rm - 1, rd);
  return Math.ceil((ret - pickup) / (1000 * 60 * 60 * 24));
}

function detectBufferType(buffer) {
  const bytes = new Uint8Array(buffer);
  for (const [type, magic] of Object.entries(MAGIC_BYTES)) {
    if (magic.every((byte, i) => bytes[i] === byte)) return type;
  }
  return null;
}

export async function validateBooking(fields, file) {
  const errors = {};
  const clean = {};

  const name = cleanLine(fields.name, 80);
  if (name.length < 2 || name.length > 80) {
    errors.name = 'Name must be between 2 and 80 characters.';
  }
  clean.name = name;

  const email = cleanLine(fields.email, 254);
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!email || email.length > 254 || /\s/.test(email) || !emailRegex.test(email)) {
    errors.email = 'Please provide a valid email address.';
  }
  clean.email = email;

  const phoneDigits = typeof fields.phone === 'string'
    ? fields.phone.replace(/[\s\-()]/g, '').replace(/^\+/, '')
    : '';
  if (!/^\d{7,15}$/.test(phoneDigits)) {
    errors.phone = 'Please provide a valid phone number.';
  }
  clean.phone = cleanLine(fields.phone, 20);

  const age = Number(fields.age);
  if (!Number.isInteger(age) || age < 25 || age > 99) {
    errors.age = 'Minimum driver age is 25.';
  }
  clean.age = age;

  const vehicleId = Number(fields.vehicleId);
  const vehicle = Number.isInteger(vehicleId)
    ? fleet.find((v) => v.id === vehicleId)
    : undefined;
  if (!fields.vehicleId || !vehicle) {
    errors.vehicle = 'Please select a valid vehicle from the fleet.';
  }
  clean.vehicle = vehicle || null;

  const pickupDate = fields.pickupDate;
  if (!isValidCalendarDate(pickupDate)) {
    errors.pickupDate = 'Please provide a valid pickup date.';
  }

  const returnDate = fields.returnDate;
  if (!isValidCalendarDate(returnDate)) {
    errors.returnDate = 'Please provide a valid return date.';
  }

  const pickupTime = fields.pickupTime;
  if (!isValidTime(pickupTime)) {
    errors.pickupTime = 'Pickup time must be between 08:00 and 18:00, in 15-minute increments.';
  }

  const returnTime = fields.returnTime;
  if (!isValidTime(returnTime)) {
    errors.returnTime = 'Return time must be between 08:00 and 18:00, in 15-minute increments.';
  }

  clean.pickupDate = pickupDate;
  clean.pickupTime = pickupTime;
  clean.returnDate = returnDate;
  clean.returnTime = returnTime;

  if (!errors.pickupDate) {
    const { date: todayTrinidad, minutes: nowMinutes } = nowInTrinidad();
    if (pickupDate < todayTrinidad) {
      errors.pickupDate = 'Pickup date cannot be in the past.';
    } else if (pickupDate === todayTrinidad && nowMinutes >= 16 * 60) {
      errors.pickupDate = 'Same-day pickups are not available after 4:00 PM.';
    }
  }

  let days = 0;
  if (!errors.pickupDate && !errors.returnDate) {
    days = daysBetween(pickupDate, returnDate);
    if (days < 1) {
      errors.returnDate = 'Return date must be after the pickup date.';
    }
  }
  clean.days = days;
  clean.totalPrice = vehicle && days > 0 ? vehicle.pricePerDay * days : 0;

  if (!file || typeof file.size !== 'number' || file.size === 0) {
    errors.permit = "Driver's permit is required.";
  } else if (file.size > MAX_PERMIT_BYTES) {
    errors.permit = "Driver's permit file is too large (max 4MB).";
  } else {
    const buffer = await file.arrayBuffer();
    const detectedType = detectBufferType(buffer);
    if (!detectedType || !ALLOWED_PERMIT_TYPES.includes(detectedType)) {
      errors.permit = "Driver's permit must be a JPEG, PNG or PDF file.";
    } else {
      clean.permitBuffer = Buffer.from(buffer);
      clean.permitType = detectedType;
      clean.permitExt = EXT_BY_TYPE[detectedType];
    }
  }

  return { ok: Object.keys(errors).length === 0, errors, clean };
}
