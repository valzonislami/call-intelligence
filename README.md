# Call Intelligence Engine

Submit a synthetic call recording and get a timestamped transcript with agent and customer speaker labels. The result also includes the names and callback number supported by the conversation or supplied call metadata. Missing fields can remain null.

The Express API accepts the upload and returns a call ID. A BullMQ worker retrieves the audio, normalizes it with FFmpeg, runs the Python speech pipeline with WhisperX, and assembles the transcript and metadata. PostgreSQL stores call state and results. The browser interface lets you follow the job and review its output. This repository contains the source for a local prototype. There is no hosted demo.

## Start with the tests

Use Node.js 22 and npm. From the repository root:

~~~sh
npm ci
npx --no-install prisma generate
npm run typecheck
npm run test:run
~~~

The automated suite exercises validation, queue submission, orchestration, speaker mapping, extraction helpers and evaluation without paid inference. It uses mocks for external services. Passing this suite does not measure transcription accuracy on live calls.

## Run the local stack

1. Install Docker with Compose. Copy `.env.example` to `.env`. Keep it out of Git.
2. For full processing, configure your own Anthropic API key and models supported by your account. Transcript excerpts are sent to the configured provider for labelling or extraction. Provider usage can cost money. For audio diarization, configure a Hugging Face token with access to the required model. Model downloads need disk space, and CPU processing can be slow.
3. Run `docker compose up --build`. The API, worker, Redis and PostgreSQL run locally. Open [the review interface](http://localhost:3100) or [the API reference](http://localhost:3100/docs). No AWS account is needed.
4. Use **synthetic audio only**. On macOS with system voices and FFmpeg installed, run the following to generate a fictional recording and local reference files.

~~~sh
bash samples/make-sample.sh samples/demo.wav
curl -F 'audio=@samples/demo.wav' \
  -F 'metadata={"call_id":"demo_001","language":"en","country_code":"US"}' \
  http://localhost:3100/api/v1/calls
curl http://localhost:3100/api/v1/calls/demo_001
curl http://localhost:3100/api/v1/calls/demo_001/result
~~~

Poll the status endpoint before fetching the result. To stop the stack, run `docker compose down`. The included sample dialogue is fictional and does not come from a customer call.

## Read the implementation

| Question | Where to look |
| --- | --- |
| What happens after an upload? | [Call service](src/modules/calls/calls.service.ts) and [queue worker](src/queue/call.worker.ts) |
| How are long recordings handled? | [Chunking](src/pipeline/chunking.ts) and [transcription](src/pipeline/transcribe.ts) |
| How are speakers and metadata resolved? | [Speaker mapping](src/pipeline/speakers.ts), [text-based speaker labels](src/pipeline/speaker-labelling.ts) and [extraction](src/pipeline/extract.ts) |
| How are results evaluated? | [Evaluation CLI](src/cli/evaluate.ts) and [synthetic sample generator](samples/make-sample.sh) |

Audio diarization distinguishes voices. Assigning those voices to agent and customer roles is a separate step. When diarization is unavailable, the text-based path uses conversational context. Overlapping speech and ambiguous introductions can produce incorrect labels.

## Scope and privacy

This prototype has no production authentication, tenant isolation or automatic retention policy. Keep it on localhost. Do not submit private recordings or personal information. No customer audio, provider credentials, cloud deployment configuration or pretrained model weights are included.

[Portfolio case study](https://valzonislami.dev/project/call-intelligence-engine/)
