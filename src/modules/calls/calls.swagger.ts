/**
 * OpenAPI description of the calls module.
 *
 * Written by hand rather than generated, because the one endpoint that needs
 * documenting most — the multipart submit with its JSON `metadata` field — is
 * exactly the shape generators get wrong. The document lives beside the code
 * it describes so a route change and its doc change are the same review.
 */

const errorResponse = {
  type: 'object',
  properties: {
    error: { type: 'string', example: 'Invalid call metadata' },
    details: { type: 'array', items: { type: 'string' } },
  },
} as const;

const transcriptTurn = {
  type: 'object',
  properties: {
    speaker: { type: 'string', enum: ['Agent', 'Customer'] },
    start_time: { type: 'string', example: '00:02:15', description: 'HH:MM:SS from the start of the call' },
    end_time: { type: 'string', example: '00:02:22' },
    text: { type: 'string' },
  },
} as const;

export const callsSchemas = {
  SubmitAccepted: {
    type: 'object',
    properties: {
      call_id: { type: 'string', example: 'call_987654321' },
      status: { type: 'string', example: 'queued' },
      queued_at: { type: 'string', format: 'date-time' },
      links: {
        type: 'object',
        properties: {
          status: { type: 'string', example: '/api/v1/calls/call_987654321' },
          result: { type: 'string', example: '/api/v1/calls/call_987654321/result' },
        },
      },
    },
  },
  CallStatus: {
    type: 'object',
    properties: {
      call_id: { type: 'string' },
      status: { type: 'string', enum: ['queued', 'processing', 'completed', 'failed'] },
      queued_at: { type: 'string', format: 'date-time' },
      started_at: { type: 'string', format: 'date-time', nullable: true },
      completed_at: { type: 'string', format: 'date-time', nullable: true },
      timings_ms: {
        type: 'object',
        nullable: true,
        description: 'Milliseconds spent in each pipeline stage',
        additionalProperties: { type: 'integer' },
        example: { download: 2, preprocess: 268, transcribe: 53019, speakers: 3480, extract: 2690 },
      },
      error: { type: 'string', nullable: true },
    },
  },
  CallResult: {
    type: 'object',
    description: 'The finished analysis, with speaker-labelled turns and extracted metadata',
    properties: {
      call_id: { type: 'string', example: 'call_987654321' },
      call_duration_seconds: { type: 'integer', example: 3420 },
      extracted_metadata: {
        type: 'object',
        properties: {
          agent_name: { type: 'string', nullable: true, example: 'Avery Lane' },
          customer_name: { type: 'string', nullable: true, example: 'Riley Reed' },
          customer_phone_number: {
            type: 'string',
            nullable: true,
            description: 'E.164 phone number',
            example: '+12025550147',
          },
        },
      },
      transcript: { type: 'array', items: transcriptTurn },
    },
  },
  CallList: {
    type: 'object',
    properties: {
      total: { type: 'integer' },
      items: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            call_id: { type: 'string' },
            status: { type: 'string', enum: ['queued', 'processing', 'completed', 'failed'] },
            duration_seconds: { type: 'integer', nullable: true },
            agent_name: { type: 'string', nullable: true },
            customer_name: { type: 'string', nullable: true },
            turn_count: { type: 'integer' },
            queued_at: { type: 'string', format: 'date-time' },
            completed_at: { type: 'string', format: 'date-time', nullable: true },
          },
        },
      },
    },
  },
  SearchResults: {
    type: 'object',
    properties: {
      results: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            call_id: { type: 'string' },
            text: { type: 'string', description: 'The matching transcript turn' },
            start_time: { type: 'string', example: '00:03:15' },
          },
        },
      },
    },
  },
  Error: errorResponse,
} as const;

export const callsPaths = {
  '/calls': {
    post: {
      tags: ['Calls'],
      summary: 'Submit a call recording for processing',
      description:
        'Accepts the audio and returns immediately with 202; processing happens '
        + 'asynchronously on the worker. Poll the status link, then fetch the result.',
      requestBody: {
        required: true,
        content: {
          'multipart/form-data': {
            schema: {
              type: 'object',
              required: ['audio', 'metadata'],
              properties: {
                audio: {
                  type: 'string',
                  format: 'binary',
                  description: 'A readable recording up to 60 minutes. Accepted extensions: wav, mp3, m4a, flac, ogg, opus, aac, wma. Default max 300 MB.',
                },
                metadata: {
                  type: 'string',
                  description:
                    'JSON string. `call_id` is required (letters, numbers, hyphen, underscore). '
                    + '`ani` is the telephony caller ID and, when present, outranks any phone '
                    + 'number spoken in the call. `language` is a two-letter ISO code, default '
                    + '"en"; English routes to the fast English model, other languages to the '
                    + 'multilingual one. `country_code` interprets national-format phone numbers. '
                    + '`agent_id`, `agent_name`, `customer_name` are optional.',
                  example: '{"call_id": "call_987654321", "ani": "+12025550147", "language": "en", "country_code": "US"}',
                },
              },
            },
          },
        },
      },
      responses: {
        202: {
          description: 'Queued for processing',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/SubmitAccepted' } } },
        },
        400: {
          description: 'Missing audio, invalid metadata, unsupported format, or duplicate call_id',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
        },
        413: { description: 'File exceeds the size limit' },
        503: { description: 'Storage or queue is temporarily unavailable' },
      },
    },
    get: {
      tags: ['Calls'],
      summary: 'List calls, newest first',
      parameters: [
        { name: 'limit', in: 'query', schema: { type: 'integer', default: 50, maximum: 200 } },
        { name: 'offset', in: 'query', schema: { type: 'integer', default: 0 } },
      ],
      responses: {
        200: {
          description: 'Calls with their processing state and extracted names',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/CallList' } } },
        },
      },
    },
  },
  '/calls/search': {
    get: {
      tags: ['Calls'],
      summary: 'Search across every transcript',
      parameters: [
        {
          name: 'q',
          in: 'query',
          required: true,
          schema: { type: 'string', minLength: 2 },
          description: 'Case-insensitive text match, minimum 2 characters',
        },
      ],
      responses: {
        200: {
          description: 'Matching transcript turns with their call and timestamp',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/SearchResults' } } },
        },
        400: {
          description: 'Search term too short',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
        },
      },
    },
  },
  '/calls/{callId}': {
    get: {
      tags: ['Calls'],
      summary: 'Processing status of a call',
      parameters: [
        { name: 'callId', in: 'path', required: true, schema: { type: 'string' } },
      ],
      responses: {
        200: {
          description: 'Current status with per-stage timings once processing ran',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/CallStatus' } } },
        },
        404: {
          description: 'Unknown call_id',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
        },
      },
    },
  },
  '/calls/{callId}/result': {
    get: {
      tags: ['Calls'],
      summary: 'The finished analysis (result schema)',
      parameters: [
        { name: 'callId', in: 'path', required: true, schema: { type: 'string' } },
      ],
      responses: {
        200: {
          description: 'Timestamped transcript with speaker roles and extracted metadata',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/CallResult' } } },
        },
        400: {
          description: 'Call exists but is not completed yet',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
        },
        404: {
          description: 'Unknown call_id',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
        },
      },
    },
  },
} as const;
