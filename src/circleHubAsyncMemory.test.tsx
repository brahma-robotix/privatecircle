import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor, act } from '@testing-library/react';
import { CircleHubProvider, useCircleHub } from './context/CircleHubContext';
import { CircleDataService } from './services/circleDataService';
import { User } from './types';

const UUID_A = '11111111-1111-4111-8111-111111111111';

const mockState: { user: User | null; authMode: 'supabase' | 'mock' } = {
  user: {
    id: UUID_A,
    name: 'Member A',
    email: 'a@example.test',
    role: 'member',
    status: 'active',
    avatarBg: '#e11d48',
  },
  authMode: 'supabase',
};

vi.mock('./context/AuthContext', () => ({
  useAuth: () => ({
    currentUser: mockState.user,
    users: mockState.user ? [mockState.user] : [],
    authMode: mockState.authMode,
  }),
}));

describe('CircleHubContext async addMemory (Supabase mode)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockState.authMode = 'supabase';
    mockState.user = {
      id: UUID_A,
      name: 'Member A',
      email: 'a@example.test',
      role: 'member',
      status: 'active',
      avatarBg: '#e11d48',
    };
  });

  it('does not optimistically add a memory before DB confirmation, returns error on failure, and adds only on success', async () => {
    let resolveCreate!: (val: { memory: any; error: string | null }) => void;
    const createSpy = vi
      .spyOn(CircleDataService, 'createMemory')
      .mockResolvedValueOnce({ memory: null, error: 'Database insert rejected (42501)' })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveCreate = resolve;
          })
      );
    vi.spyOn(CircleDataService, 'fetchMilestones').mockResolvedValue({ data: [], error: null });
    vi.spyOn(CircleDataService, 'fetchLoveNotes').mockResolvedValue({ data: [], error: null });
    vi.spyOn(CircleDataService, 'fetchMemories').mockResolvedValue({ data: [], error: null });
    vi.spyOn(CircleDataService, 'fetchCalendarEvents').mockResolvedValue({ data: [], error: null });

    let ctxRef: ReturnType<typeof useCircleHub> | null = null;
    const Harness: React.FC = () => {
      ctxRef = useCircleHub();
      return null;
    };

    render(
      <CircleHubProvider isTestEnv={true} useSupabaseState={true} saved={null}>
        <Harness />
      </CircleHubProvider>
    );

    const payload = {
      type: 'image' as const,
      url: 'https://signed.example.test/p.jpg',
      filePath: `${UUID_A}/p.jpg`,
      caption: 'Private photo',
      album: 'All' as const,
      visibility: 'private' as const,
      uploadedBy: UUID_A,
      uploaderName: 'Member A',
    };

    // 1) Failure returns error and leaves memories empty (no optimistic entry)
    let failRes: any;
    await act(async () => {
      failRes = await ctxRef!.addMemory(payload);
    });
    expect(failRes.memory).toBeNull();
    expect(failRes.error).toContain('42501');
    expect(ctxRef!.memories).toHaveLength(0);

    // 2) Pending DB save does NOT add entry until resolved
    let pendingPromise!: Promise<any>;
    act(() => {
      pendingPromise = ctxRef!.addMemory(payload);
    });
    expect(ctxRef!.memories).toHaveLength(0);
    expect(createSpy).toHaveBeenCalledTimes(2);

    const confirmed = {
      ...payload,
      id: 'mem-confirmed-1',
      date: 'Today',
      reactions: {},
      comments: [],
    };
    await act(async () => {
      resolveCreate({ memory: confirmed, error: null });
      const okRes = await pendingPromise;
      expect(okRes.error).toBeNull();
      expect(okRes.memory?.id).toBe('mem-confirmed-1');
    });

    await waitFor(() => expect(ctxRef!.memories).toHaveLength(1));
    expect(ctxRef!.memories[0].id).toBe('mem-confirmed-1');
    expect(ctxRef!.memories[0].visibility).toBe('private');
  });

  it('rejects suspended users without calling CircleDataService.createMemory', async () => {
    mockState.user = { ...mockState.user!, status: 'suspended' };
    const createSpy = vi.spyOn(CircleDataService, 'createMemory');

    let ctxRef: ReturnType<typeof useCircleHub> | null = null;
    const Harness: React.FC = () => {
      ctxRef = useCircleHub();
      return null;
    };

    render(
      <CircleHubProvider isTestEnv={true} useSupabaseState={true} saved={null}>
        <Harness />
      </CircleHubProvider>
    );

    const res = await ctxRef!.addMemory({
      type: 'image',
      url: 'https://signed.example.test/p.jpg',
      caption: 'Blocked',
      album: 'All',
      visibility: 'private',
      uploadedBy: UUID_A,
      uploaderName: 'Member A',
    });
    expect(res.memory).toBeNull();
    expect(res.error).toContain('suspended');
    expect(createSpy).not.toHaveBeenCalled();
  });
});
