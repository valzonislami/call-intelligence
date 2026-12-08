import 'dotenv/config';
import Joi from 'joi';

/**
 * Configuration is validated once, at boot. A missing variable fails the process
 * immediately with a readable message, rather than surfacing as a confusing
 * error deep inside a worker thirty minutes into a job.
 */
const schema = Joi.object({
  NODE_ENV: Joi.string().valid('development', 'test', 'production').default('development'),
  PORT: Joi.number().port().default(3100),
  LOG_LEVEL: Joi.string().valid('trace', 'debug', 'info', 'warn', 'error').default('info'),

  STARTUP_ROLE: Joi.string().valid('api', 'worker').default('api'),
  WORKER_CONCURRENCY: Joi.number().min(1).default(2),
  ENABLE_QUEUE_DASHBOARD: Joi.boolean().optional(),


  MAX_UPLOAD_MB: Joi.number().integer().min(1).max(500).default(300),
  MAX_AUDIO_DURATION_SECONDS: Joi.number().integer().min(1).default(3600),

  REDIS_URL: Joi.string().uri({ scheme: ['redis', 'rediss'] }).default('redis://localhost:6379'),

  STORAGE_DRIVER: Joi.string().valid('local', 's3').default('local'),
  STORAGE_LOCAL_PATH: Joi.string().default('./storage'),

  ANTHROPIC_API_KEY: Joi.string().allow('').default(''),
  EXTRACTION_MODEL: Joi.string().default('claude-opus-5'),
  /** Speaker labelling is a two-way classification; it does not need a frontier model. */
  LABELLING_MODEL: Joi.string().default('claude-sonnet-5'),

  PYTHON_BIN: Joi.string().default('python3'),
  /** Must be a multilingual checkpoint unless every call is English: the
   *  `.en` models cannot transcribe other languages and hallucinate instead. */
  WHISPER_MODEL: Joi.string().default('base'),
  /** Model for English calls; empty falls back to WHISPER_MODEL. English-only
   *  checkpoints (distil-large-v3) are faster at near-identical accuracy. */
  WHISPER_MODEL_EN: Joi.string().allow('').default(''),
  HUGGINGFACE_TOKEN: Joi.string().allow('').default(''),
  /** Forced alignment costs ~1/3 of runtime on CPU for word-level timestamps. */
  ENABLE_ALIGNMENT: Joi.boolean().default(true),
  ENABLE_DENOISE: Joi.boolean().default(false),
  /** Transcription device: cpu | cuda. CTranslate2 has no Apple-GPU backend. */
  WHISPER_DEVICE: Joi.string().valid('cpu', 'cuda').default('cpu'),
  /** Compute device for diarization: cpu | mps (Apple) | cuda. */
  DIARIZE_DEVICE: Joi.string().valid('cpu', 'mps', 'cuda').default('cpu'),
  STT_TIMEOUT_SECONDS: Joi.number().integer().min(60).default(1800),
  /** Pin the language when known; blank auto-detects. */
  CALL_LANGUAGE: Joi.string().allow('').default(''),

  /** Chunk length in seconds for long-form audio. */
  CHUNK_SECONDS: Joi.number().min(30).default(600),
  /** Files shorter than this are transcribed in a single pass. */
  CHUNK_THRESHOLD_SECONDS: Joi.number().min(60).default(1200),
}).unknown(true);

const { value, error } = schema.validate(process.env, { abortEarly: false });

if (error) {
  const details = error.details.map((d) => `  ${d.message}`).join('\n');
  throw new Error(`Invalid environment configuration:\n${details}`);
}

const env = value as Record<string, string | number>;

export const config = {
  nodeEnv: String(env.NODE_ENV),
  isProduction: env.NODE_ENV === 'production',
  port: Number(env.PORT),
  logLevel: String(env.LOG_LEVEL),

  startupRole: String(env.STARTUP_ROLE) as 'api' | 'worker',
  workerConcurrency: Number(env.WORKER_CONCURRENCY),
  enableQueueDashboard: env.ENABLE_QUEUE_DASHBOARD === undefined
    ? env.NODE_ENV !== 'production'
    : String(env.ENABLE_QUEUE_DASHBOARD) === 'true',

  ingestion: {
    maxUploadBytes: Number(env.MAX_UPLOAD_MB) * 1024 * 1024,
    maxAudioDurationSeconds: Number(env.MAX_AUDIO_DURATION_SECONDS),
  },

  redisUrl: String(env.REDIS_URL),

  storage: {
    driver: String(env.STORAGE_DRIVER) as 'local' | 's3',
    localPath: String(env.STORAGE_LOCAL_PATH),
  },

  anthropic: {
    apiKey: String(env.ANTHROPIC_API_KEY),
    model: String(env.EXTRACTION_MODEL),
    labellingModel: String(env.LABELLING_MODEL),
  },

  transcription: {
    pythonBin: String(env.PYTHON_BIN),
    whisperModel: String(env.WHISPER_MODEL),
    whisperModelEnglish: String(env.WHISPER_MODEL_EN) || String(env.WHISPER_MODEL),
    huggingfaceToken: String(env.HUGGINGFACE_TOKEN),
    language: String(env.CALL_LANGUAGE),
    enableAlignment: String(env.ENABLE_ALIGNMENT) !== 'false',
    enableDenoise: String(env.ENABLE_DENOISE) !== 'false',
    whisperDevice: String(env.WHISPER_DEVICE),
    diarizeDevice: String(env.DIARIZE_DEVICE),
    timeoutMs: Number(env.STT_TIMEOUT_SECONDS) * 1000,
    chunkSeconds: Number(env.CHUNK_SECONDS),
    chunkThresholdSeconds: Number(env.CHUNK_THRESHOLD_SECONDS),
  },
} as const;

export type Config = typeof config;
