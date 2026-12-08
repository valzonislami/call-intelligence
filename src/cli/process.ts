import { basename, extname, resolve } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { audioKey, storage } from '@/storage';
import { processCall } from '@/pipeline';
import type { CallMetadata } from '@/common/types';
import { logger } from '@/common/logger';

/**
 * Runs the pipeline against a local file, bypassing the API and the queue.
 *
 * Useful for demos and for measuring a single call end to end without Redis in
 * the picture. It calls exactly the same pipeline the worker calls, so a result
 * produced here is the result production would produce.
 *
 *   npm run process -- ./samples/call.wav --call-id demo_001 --ani "+12025550147"
 */
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const audioPath = args[0];

  if (!audioPath || audioPath.startsWith('--')) {
    console.error('usage: npm run process -- <audio-file> [--call-id ID] [--ani NUMBER] [--country-code US] [--out FILE]');
    process.exit(1);
  }

  const flag = (name: string): string | undefined => {
    const index = args.indexOf(`--${name}`);
    return index >= 0 ? args[index + 1] : undefined;
  };

  const callId = flag('call-id') ?? `local_${basename(audioPath, extname(audioPath))}`;
  const metadata: CallMetadata = {
    call_id: callId,
    ...(flag('ani') ? { ani: flag('ani') } : {}),
    ...(flag('agent-name') ? { agent_name: flag('agent-name') } : {}),
    ...(flag('country-code') ? { country_code: flag('country-code')?.toUpperCase() } : {}),
  };

  const key = audioKey(callId, extname(audioPath).replace('.', '') || 'wav');
  await storage.put(key, await readFile(resolve(audioPath)));

  const startedAt = Date.now();
  const { result, timings } = await processCall({ call_id: callId, audio_key: key, metadata });
  const elapsed = (Date.now() - startedAt) / 1000;

  const outPath = flag('out') ?? `./${callId}.json`;
  await writeFile(outPath, JSON.stringify(result, null, 2));

  const audioSeconds = result.call_duration_seconds;
  logger.info(
    {
      timings_ms: timings,
      wall_clock_s: Number(elapsed.toFixed(1)),
      audio_s: audioSeconds,
      realtime_factor: Number((audioSeconds / elapsed).toFixed(1)),
      turns: result.transcript.length,
      output: outPath,
    },
    'pipeline finished',
  );
}

main().catch((error: unknown) => {
  logger.fatal({ err: error }, 'pipeline failed');
  process.exit(1);
});
