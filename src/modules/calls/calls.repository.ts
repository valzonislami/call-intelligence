import { CallStatus, Speaker, type Call, type CallTurn, type Prisma } from '@prisma/client';
import { prisma } from '@/common/prisma';
import { fromTimestamp, toTimestamp } from '@/common/time';
import type {
  CallAnalysisResult,
  CallMetadata,
  CallRecord,
  ProcessingStatus,
  TranscriptTurn,
} from '@/common/types';

type CallWithTurns = Call & { turns: CallTurn[] };

const STATUS_FROM_DB: Record<CallStatus, ProcessingStatus> = {
  [CallStatus.QUEUED]: 'queued',
  [CallStatus.PROCESSING]: 'processing',
  [CallStatus.COMPLETED]: 'completed',
  [CallStatus.FAILED]: 'failed',
};

/** Turns are stored in seconds and rendered as `HH:MM:SS` on the way out. */
function toTranscript(turns: CallTurn[]): TranscriptTurn[] {
  return turns.map((turn) => ({
    speaker: turn.speaker === Speaker.AGENT ? 'Agent' : 'Customer',
    start_time: toTimestamp(turn.startSeconds),
    end_time: toTimestamp(turn.endSeconds),
    text: turn.text,
  }));
}

function toRecord(row: CallWithTurns): CallRecord {
  const metadata: CallMetadata = {
    call_id: row.callId,
    ...(row.ani ? { ani: row.ani } : {}),
    ...(row.agentId ? { agent_id: row.agentId } : {}),
  };

  const record: CallRecord = {
    call_id: row.callId,
    status: STATUS_FROM_DB[row.status],
    audio_key: row.audioKey,
    metadata,
    queued_at: row.queuedAt.toISOString(),
    ...(row.startedAt ? { started_at: row.startedAt.toISOString() } : {}),
    ...(row.completedAt ? { completed_at: row.completedAt.toISOString() } : {}),
    ...(row.error ? { error: row.error } : {}),
    ...(row.timings ? { timings: row.timings as Record<string, number> } : {}),
  };

  if (row.status === CallStatus.COMPLETED) {
    record.result = {
      call_id: row.callId,
      call_duration_seconds: row.durationSeconds ?? 0,
      extracted_metadata: {
        agent_name: row.agentName,
        customer_name: row.customerName,
        customer_phone_number: row.customerPhoneNumber,
      },
      transcript: toTranscript(row.turns),
    };
  }

  return record;
}

const withTurns = { turns: { orderBy: { sequence: 'asc' } } } as const;

export interface CallListItem {
  call_id: string;
  status: ProcessingStatus;
  duration_seconds: number | null;
  agent_name: string | null;
  customer_name: string | null;
  turn_count: number;
  queued_at: string;
  completed_at: string | null;
}

export const callsRepository = {
  async create(input: { callId: string; audioKey: string; metadata: CallMetadata }): Promise<CallRecord> {
    const row = await prisma.call.create({
      data: {
        callId: input.callId,
        audioKey: input.audioKey,
        status: CallStatus.QUEUED,
        ani: input.metadata.ani ?? null,
        agentId: input.metadata.agent_id ?? null,
      },
      include: withTurns,
    });
    return toRecord(row);
  },

  async find(callId: string): Promise<CallRecord | null> {
    const row = await prisma.call.findUnique({ where: { callId }, include: withTurns });
    return row ? toRecord(row) : null;
  },

  async exists(callId: string): Promise<boolean> {
    return (await prisma.call.count({ where: { callId } })) > 0;
  },

  async delete(callId: string): Promise<void> {
    await prisma.call.delete({ where: { callId } });
  },

  async markProcessing(callId: string): Promise<void> {
    await prisma.call.update({
      where: { callId },
      data: { status: CallStatus.PROCESSING, startedAt: new Date(), error: null },
    });
  },

  async markFailed(callId: string, error: string): Promise<void> {
    await prisma.call.update({
      where: { callId },
      data: { status: CallStatus.FAILED, error, completedAt: new Date() },
    });
  },

  /**
   * Writes the finished analysis.
   *
   * One transaction: the turns are replaced and the call is marked complete
   * together, so a retry can never leave a call reading "completed" with a
   * half-written transcript underneath it.
   */
  async saveResult(
    callId: string,
    result: CallAnalysisResult,
    extras: { timings: Record<string, number>; language?: string },
  ): Promise<void> {
    const call = await prisma.call.findUniqueOrThrow({ where: { callId }, select: { id: true } });

    const turns: Prisma.CallTurnCreateManyInput[] = result.transcript.map((turn, index) => ({
      callId: call.id,
      sequence: index,
      speaker: turn.speaker === 'Agent' ? Speaker.AGENT : Speaker.CUSTOMER,
      startSeconds: fromTimestamp(turn.start_time),
      endSeconds: fromTimestamp(turn.end_time),
      text: turn.text,
    }));

    await prisma.$transaction([
      prisma.callTurn.deleteMany({ where: { callId: call.id } }),
      prisma.callTurn.createMany({ data: turns }),
      prisma.call.update({
        where: { id: call.id },
        data: {
          status: CallStatus.COMPLETED,
          completedAt: new Date(),
          durationSeconds: result.call_duration_seconds,
          agentName: result.extracted_metadata.agent_name,
          customerName: result.extracted_metadata.customer_name,
          customerPhoneNumber: result.extracted_metadata.customer_phone_number,
          language: extras.language ?? null,
          timings: extras.timings,
          error: null,
        },
      }),
    ]);
  },

  /** Newest first, for the dashboard list. */
  async list(limit = 50, offset = 0): Promise<{ items: CallListItem[]; total: number }> {
    const [rows, total] = await Promise.all([
      prisma.call.findMany({
        orderBy: { queuedAt: 'desc' },
        take: Math.min(limit, 200),
        skip: offset,
        include: { _count: { select: { turns: true } } },
      }),
      prisma.call.count(),
    ]);

    return {
      total,
      items: rows.map((row) => ({
        call_id: row.callId,
        status: STATUS_FROM_DB[row.status],
        duration_seconds: row.durationSeconds,
        agent_name: row.agentName,
        customer_name: row.customerName,
        turn_count: row._count.turns,
        queued_at: row.queuedAt.toISOString(),
        completed_at: row.completedAt?.toISOString() ?? null,
      })),
    };
  },

  /**
   * Search across every transcript.
   *
   * This is why turns are rows rather than a JSON blob on the call: "every call
   * where someone mentioned price" is a query, not a scan of serialised
   * documents.
   */
  async search(term: string, limit = 20): Promise<Array<{ call_id: string; text: string; start_time: string }>> {
    const rows = await prisma.callTurn.findMany({
      where: { text: { contains: term, mode: 'insensitive' } },
      orderBy: { call: { queuedAt: 'desc' } },
      take: Math.min(limit, 100),
      include: { call: { select: { callId: true } } },
    });

    return rows.map((row) => ({
      call_id: row.call.callId,
      text: row.text,
      start_time: toTimestamp(row.startSeconds),
    }));
  },
};
