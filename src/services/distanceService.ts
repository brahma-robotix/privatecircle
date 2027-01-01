/**
 * Distance & Geo-Relation Calculation Service
 * Mathematical Haversine computation, flight estimates, global timezone helpers,
 * and shared partner/conversation resolution.
 */

import { Conversation, Coordinates, User } from '../types';

export interface DistanceResult {
  kilometers: number;
  miles: number;
  formattedKm: string;
  formattedMiles: string;
  approxFlightHours: number;
}

export interface PartnerContextResult {
  partner: User | null;
  directConversationId: string | null;
  circleConversation: Conversation | null;
}

const CITY_TIMEZONES: Array<[string, string]> = [
  ['new york', 'America/New_York'],
  ['paris', 'Europe/Paris'],
  ['tokyo', 'Asia/Tokyo'],
  ['san francisco', 'America/Los_Angeles'],
  ['los angeles', 'America/Los_Angeles'],
  ['chicago', 'America/Chicago'],
  ['toronto', 'America/Toronto'],
  ['vancouver', 'America/Vancouver'],
  ['london', 'Europe/London'],
  ['berlin', 'Europe/Berlin'],
  ['madrid', 'Europe/Madrid'],
  ['rome', 'Europe/Rome'],
  ['amsterdam', 'Europe/Amsterdam'],
  ['sydney', 'Australia/Sydney'],
  ['melbourne', 'Australia/Melbourne'],
  ['singapore', 'Asia/Singapore'],
  ['dubai', 'Asia/Dubai'],
  ['mumbai', 'Asia/Kolkata'],
  ['delhi', 'Asia/Kolkata'],
  ['bengaluru', 'Asia/Kolkata'],
  ['bangalore', 'Asia/Kolkata'],
  ['chennai', 'Asia/Kolkata'],
  ['hyderabad', 'Asia/Kolkata'],
  ['kolkata', 'Asia/Kolkata'],
  ['india', 'Asia/Kolkata'],
  ['seoul', 'Asia/Seoul'],
  ['sao paulo', 'America/Sao_Paulo'],
  ['mexico city', 'America/Mexico_City'],
  ['cairo', 'Africa/Cairo'],
  ['johannesburg', 'Africa/Johannesburg'],
];

export const resolveTimeZone = (cityName?: string): string => {
  const lower = (cityName || '').trim().toLowerCase();
  for (const [needle, tz] of CITY_TIMEZONES) {
    if (lower.includes(needle)) {
      return tz;
    }
  }
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
};

export const resolvePartnerContext = (
  currentUser: User | null,
  users: User[],
  conversations: Conversation[]
): PartnerContextResult => {
  const circleConversation = conversations.find((c) => c.type === 'group') || null;
  if (!currentUser) {
    return { partner: null, directConversationId: null, circleConversation };
  }

  const activeUsers = users.filter((u) => u.status === 'active');
  let partner: User | null = null;
  if (currentUser.partnerId) {
    partner = activeUsers.find((u) => u.id === currentUser.partnerId) || null;
  }
  if (!partner) {
    partner = activeUsers.find((u) => u.partnerId === currentUser.id) || null;
  }
  if (!partner && (currentUser.id === 'user-admin' || currentUser.id === 'user-girlfriend')) {
    const legacyPartnerId = currentUser.id === 'user-admin' ? 'user-girlfriend' : 'user-admin';
    partner = activeUsers.find((u) => u.id === legacyPartnerId) || null;
  }
  if (!partner) {
    partner = activeUsers.find((u) => u.id !== currentUser.id) || null;
  }

  const directConv =
    (partner &&
      conversations.find(
        (c) => c.type === 'direct' && c.participantIds.includes(partner!.id)
      )) ||
    conversations.find((c) => c.type === 'direct') ||
    null;

  return {
    partner,
    directConversationId: directConv?.id || null,
    circleConversation,
  };
};

export const DistanceService = {
  /**
   * Calculates great-circle distance between two points using the Haversine formula
   */
  calculateDistance: (coord1: Coordinates, coord2: Coordinates): DistanceResult => {
    const R = 6371; // Earth's radius in kilometers
    const dLat = ((coord2.latitude - coord1.latitude) * Math.PI) / 180;
    const dLon = ((coord2.longitude - coord1.longitude) * Math.PI) / 180;

    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos((coord1.latitude * Math.PI) / 180) *
        Math.cos((coord2.latitude * Math.PI) / 180) *
        Math.sin(dLon / 2) *
        Math.sin(dLon / 2);

    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    const kilometers = Math.round(R * c);
    const miles = Math.round(kilometers * 0.621371);

    // Approximate commercial jet flight speed + takeoff/landing buffer
    const approxFlightHours = Math.round((kilometers / 750 + 0.75) * 10) / 10;

    return {
      kilometers,
      miles,
      formattedKm: kilometers.toLocaleString(),
      formattedMiles: miles.toLocaleString(),
      approxFlightHours,
    };
  },

  /**
   * Calculates days, hours, and minutes together from a starting date
   */
  calculateDaysTogether: (startDateString?: string): { days: number; hours: number; totalFormatted: string } => {
    if (!startDateString) {
      return { days: 0, hours: 0, totalFormatted: '0 Days' };
    }
    try {
      const start = new Date(startDateString).getTime();
      if (Number.isNaN(start)) {
        return { days: 0, hours: 0, totalFormatted: '0 Days' };
      }
      const now = Date.now();
      const diffMs = Math.max(0, now - start);

      const days = Math.floor(diffMs / (1000 * 60 * 60 * 24));
      const hours = Math.floor((diffMs % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));

      return {
        days,
        hours,
        totalFormatted: `${days} Days & ${hours} Hours`,
      };
    } catch {
      return { days: 0, hours: 0, totalFormatted: '0 Days' };
    }
  },

  /**
   * Formats a YYYY-MM-DD start date cleanly in UTC to prevent day drift.
   */
  formatStartDate: (dateString?: string): string => {
    if (!dateString) return 'Set anniversary date in Profile';
    try {
      const normalized = /^\d{4}-\d{2}-\d{2}$/.test(dateString)
        ? `${dateString}T00:00:00Z`
        : dateString;
      const date = new Date(normalized);
      if (Number.isNaN(date.getTime())) return dateString;
      return date.toLocaleDateString('en-US', {
        month: 'long',
        day: 'numeric',
        year: 'numeric',
        timeZone: 'UTC',
      });
    } catch {
      return dateString;
    }
  },

  /**
   * Formats coordinates with accurate N/S and E/W hemispheres.
   */
  formatCoordinatePair: (coords?: Coordinates): string => {
    if (!coords) return 'Coordinates hidden';
    const latDir = coords.latitude >= 0 ? '°N' : '°S';
    const lngDir = coords.longitude >= 0 ? '°E' : '°W';
    return `${Math.abs(coords.latitude).toFixed(2)}${latDir}, ${Math.abs(coords.longitude).toFixed(2)}${lngDir}`;
  },

  /**
   * Computes real hour difference between two city labels (partner vs self).
   */
  getTimezoneOffsetDiffLabel: (myCity: string, partnerCity: string): string => {
    try {
      const now = new Date();
      const myDate = new Date(now.toLocaleString('en-US', { timeZone: resolveTimeZone(myCity) }));
      const partnerDate = new Date(
        now.toLocaleString('en-US', { timeZone: resolveTimeZone(partnerCity) })
      );
      const diffHours = Math.round(((partnerDate.getTime() - myDate.getTime()) / 3600000) * 2) / 2;
      if (diffHours === 0) return 'Same time';
      return `${diffHours > 0 ? '+' : ''}${diffHours} hrs`;
    } catch {
      return 'Synced';
    }
  },

  /**
   * Formats local time for cities worldwide, falling back to browser local timezone.
   */
  getCityTime: (cityName: string): { time: string; period: string; isDaytime: boolean } => {
    const now = new Date();
    const timeZone = resolveTimeZone(cityName);

    try {
      const formatter = new Intl.DateTimeFormat('en-US', {
        timeZone,
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
      });

      const formatted = formatter.format(now);
      const [time, period] = formatted.split(' ');

      const hourFormatter = new Intl.DateTimeFormat('en-US', {
        timeZone,
        hour: 'numeric',
        hourCycle: 'h23',
      });
      const hour24 = parseInt(hourFormatter.format(now), 10);
      const isDaytime = hour24 >= 6 && hour24 < 20;

      return {
        time,
        period: period || '',
        isDaytime,
      };
    } catch {
      return { time: '12:00', period: 'PM', isDaytime: true };
    }
  },
};
