import { describe, it, expect } from 'vitest';
import { DistanceService, resolvePartnerContext } from './distanceService';
import { Conversation, User } from '../types';

const USER_1: User = {
  id: 'uuid-1',
  email: 'u1@private.test',
  name: 'Riya',
  role: 'admin',
  status: 'active',
  avatarBg: '#6366f1',
  partnerId: 'uuid-2',
  locationSettings: {
    enabled: true,
    audience: 'partner',
    duration: 'always',
    coordinates: { latitude: 19.076, longitude: 72.8777, city: 'Mumbai, India' },
  },
};

const USER_2: User = {
  id: 'uuid-2',
  email: 'u2@private.test',
  name: 'Liam',
  role: 'member',
  status: 'active',
  avatarBg: '#ec4899',
  partnerId: 'uuid-1',
  locationSettings: {
    enabled: true,
    audience: 'partner',
    duration: 'always',
    coordinates: { latitude: -33.8688, longitude: 151.2093, city: 'Sydney, Australia' },
  },
};

describe('DistanceService & resolvePartnerContext', () => {
  it('formats N/S and E/W hemispheres accurately for global coordinates', () => {
    expect(
      DistanceService.formatCoordinatePair({ latitude: 40.7128, longitude: -74.006, city: 'NYC' })
    ).toBe('40.71°N, 74.01°W');

    expect(
      DistanceService.formatCoordinatePair({ latitude: -33.8688, longitude: 151.2093, city: 'Sydney' })
    ).toBe('33.87°S, 151.21°E');
  });

  it('formats start dates cleanly in UTC and handles missing dates', () => {
    expect(DistanceService.formatStartDate('2024-02-14')).toBe('February 14, 2024');
    expect(DistanceService.formatStartDate(undefined)).toBe('Set anniversary date in Profile');
  });

  it('resolves partner and direct conversation dynamically without hardcoded IDs', () => {
    const convs: Conversation[] = [
      { id: 'group-uuid', type: 'group', name: 'Circle', participantIds: ['uuid-1', 'uuid-2'] },
      { id: 'dm-uuid', type: 'direct', name: 'Liam', participantIds: ['uuid-1', 'uuid-2'] },
    ];

    const resolved = resolvePartnerContext(USER_1, [USER_1, USER_2], convs);
    expect(resolved.partner?.id).toBe('uuid-2');
    expect(resolved.directConversationId).toBe('dm-uuid');
    expect(resolved.circleConversation?.id).toBe('group-uuid');
  });

  it('handles single-user circle cleanly without crashing on null partner', () => {
    const solo = resolvePartnerContext(USER_1, [USER_1], []);
    expect(solo.partner).toBeNull();
    expect(solo.directConversationId).toBeNull();
    expect(solo.circleConversation).toBeNull();
  });

  it('computes city times and timezone offset differences globally', () => {
    const ny = DistanceService.getCityTime('New York, USA');
    const mum = DistanceService.getCityTime('Mumbai, India');
    expect(ny.time).toBeTruthy();
    expect(mum.time).toBeTruthy();
    const diff = DistanceService.getTimezoneOffsetDiffLabel('Mumbai, India', 'Mumbai, India');
    expect(diff).toBe('Same time');
  });
});
