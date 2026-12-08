-- CreateEnum
CREATE TYPE "CallStatus" AS ENUM ('QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "Speaker" AS ENUM ('AGENT', 'CUSTOMER');

-- CreateTable
CREATE TABLE "calls" (
    "id" TEXT NOT NULL,
    "call_id" TEXT NOT NULL,
    "status" "CallStatus" NOT NULL DEFAULT 'QUEUED',
    "audio_key" TEXT NOT NULL,
    "ani" TEXT,
    "agent_id" TEXT,
    "duration_seconds" INTEGER,
    "agent_name" TEXT,
    "customer_name" TEXT,
    "customer_phone_number" TEXT,
    "language" TEXT,
    "timings" JSONB,
    "error" TEXT,
    "queued_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "calls_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "call_turns" (
    "id" TEXT NOT NULL,
    "call_id" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "speaker" "Speaker" NOT NULL,
    "start_seconds" DOUBLE PRECISION NOT NULL,
    "end_seconds" DOUBLE PRECISION NOT NULL,
    "text" TEXT NOT NULL,

    CONSTRAINT "call_turns_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "calls_call_id_key" ON "calls"("call_id");

-- CreateIndex
CREATE INDEX "calls_status_queued_at_idx" ON "calls"("status", "queued_at");

-- CreateIndex
CREATE INDEX "call_turns_call_id_start_seconds_idx" ON "call_turns"("call_id", "start_seconds");

-- CreateIndex
CREATE UNIQUE INDEX "call_turns_call_id_sequence_key" ON "call_turns"("call_id", "sequence");

-- AddForeignKey
ALTER TABLE "call_turns" ADD CONSTRAINT "call_turns_call_id_fkey" FOREIGN KEY ("call_id") REFERENCES "calls"("id") ON DELETE CASCADE ON UPDATE CASCADE;
