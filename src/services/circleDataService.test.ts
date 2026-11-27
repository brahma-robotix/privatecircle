import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CircleDataService, isUuid, toSqlDateString } from './circleDataService';
import { MediaStorageService } from './mediaStorageService';
import * as supabaseClientModule from './supabaseClient';
import { User } from '../types';

const TEST_UUID_1 = '11111111-1111-4111-8111-111111111111';
const TEST_UUID_2 = '22222222-2222-4222-8222-222222222222';

const SAMPLE_USERS: User[] = [
  {
    id: TEST_UUID_1,
    email: 'alex@private.test',
    name: 'Alex',
    role: 'admin',
    status: 'active',
    avatarBg: '#6366f1',
  },
  {
    id: TEST_UUID_2,
    email: 'maya@private.test',
    name: 'Maya',
    role: 'member',
    status: 'active',
    avatarBg: '#ec4899',
  },
];

describe('CircleDataService', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('validates UUIDs and normalizes SQL date strings safely', () => {
    expect(isUuid(TEST_UUID_1)).toBe(true);
    expect(isUuid('conv-alex-maya')).toBe(false);
    expect(isUuid(null)).toBe(false);

    expect(toSqlDateString('2026-09-20')).toBe('2026-09-20');
    expect(toSqlDateString('Today')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(toSqlDateString()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('creates love notes and milestones with UUID-safe partner_id handling', async () => {
    const insertCalls: Record<string, any> = {};

    const mockSupabase = {
      from: vi.fn((table: string) => ({
        insert: vi.fn((payload: any) => {
          insertCalls[table] = payload;
          return {
            select: vi.fn().mockReturnValue({
              single: vi.fn().mockResolvedValue({
                data: {
                  id: '33333333-3333-4333-8333-333333333333',
                  ...payload,
                  created_at: '2026-09-20T12:00:00Z',
                },
                error: null,
              }),
            }),
          };
        }),
      })),
    } as any;

    vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
    vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue(mockSupabase);

    const noteRes = await CircleDataService.createLoveNote(
      TEST_UUID_1,
      'Alex',
      TEST_UUID_2,
      'Missing you ❤️'
    );
    expect(noteRes.error).toBeNull();
    expect(noteRes.note?.content).toBe('Missing you ❤️');
    expect(insertCalls.love_notes.partner_id).toBe(TEST_UUID_2);

    const mileRes = await CircleDataService.createMilestone(TEST_UUID_1, 'not-a-uuid', {
      title: 'First Trip',
      date: 'Today',
      category: 'trips',
      description: 'Paris weekend',
      icon: '✈️',
    });
    expect(mileRes.error).toBeNull();
    expect(mileRes.milestone?.title).toBe('First Trip');
    expect(insertCalls.relationship_milestones.partner_id).toBeNull();
    expect(insertCalls.relationship_milestones.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('hydrates memories with comments, reactions, and signed storage URLs', async () => {
    const memId = '44444444-4444-4444-8444-444444444444';

    const mockSupabase = {
      from: vi.fn((table: string) => {
        if (table === 'memories') {
          return {
            select: vi.fn().mockReturnValue({
              order: vi.fn().mockResolvedValue({
                data: [
                  {
                    id: memId,
                    uploaded_by: TEST_UUID_2,
                    type: 'image',
                    url: `${TEST_UUID_2}/123_paris.jpg`,
                    caption: 'Evening walk',
                    album: 'Paris Moments',
                    visibility: 'partner',
                    date: '2026-09-10',
                    created_at: '2026-09-10T18:00:00Z',
                  },
                ],
                error: null,
              }),
            }),
          };
        }
        if (table === 'memory_comments') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockReturnValue({
                order: vi.fn().mockResolvedValue({
                  data: [
                    {
                      id: 'comment-1',
                      memory_id: memId,
                      author_id: TEST_UUID_1,
                      text: 'Favorite photo!',
                      created_at: '2026-09-10T18:05:00Z',
                    },
                  ],
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'memory_reactions') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({
                data: [{ id: 'react-1', memory_id: memId, user_id: TEST_UUID_1, emoji: '❤️' }],
                error: null,
              }),
            }),
          };
        }
        return {};
      }),
    } as any;

    vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
    vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue(mockSupabase);
    vi.spyOn(MediaStorageService, 'getSignedUrl').mockResolvedValue(
      'https://signed.example.test/paris.jpg?token=xyz'
    );

    const res = await CircleDataService.fetchMemories(SAMPLE_USERS);
    expect(res.error).toBeNull();
    expect(res.data).toHaveLength(1);
    expect(res.data[0].url).toBe('https://signed.example.test/paris.jpg?token=xyz');
    expect(res.data[0].uploaderName).toBe('Maya');
    expect(res.data[0].comments?.[0].authorName).toBe('Alex');
    expect(res.data[0].reactions?.['❤️']).toEqual([TEST_UUID_1]);
  });

  it('logs calls safely and sets non-UUID conversation_id to null', async () => {
    let insertedCall: any = null;
    const mockSupabase = {
      from: vi.fn(() => ({
        insert: vi.fn((payload: any) => {
          insertedCall = payload;
          return {
            select: vi.fn().mockReturnValue({
              single: vi.fn().mockResolvedValue({
                data: {
                  id: '55555555-5555-4555-8555-555555555555',
                  ...payload,
                  created_at: '2026-09-20T12:00:00Z',
                },
                error: null,
              }),
            }),
          };
        }),
      })),
    } as any;

    vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
    vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue(mockSupabase);

    const res = await CircleDataService.createCallLog({
      callerId: TEST_UUID_1,
      receiverId: TEST_UUID_2,
      conversationId: 'conv-alex-maya',
      callType: 'video',
      direction: 'outgoing',
      status: 'completed',
      durationSeconds: 120,
    });

    expect(res.error).toBeNull();
    expect(insertedCall.conversation_id).toBeNull();
    expect(insertedCall.duration_seconds).toBe(120);
  });
});
