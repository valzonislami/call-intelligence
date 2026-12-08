export type Speaker = "Agent" | "Customer";

export interface TranscriptTurn {
  speaker: Speaker;
  start_time: string;
  end_time: string;
  text: string;
}

export interface ExtractedMetadata {
  agent_name: string | null;
  customer_name: string | null;
  customer_phone_number: string | null;
}

/** The final payload written to storage and returned to the caller. */
export interface CallAnalysisResult {
  call_id: string;
  call_duration_seconds: number;
  extracted_metadata: ExtractedMetadata;
  transcript: TranscriptTurn[];
}

export interface CallMetadata {
  call_id: string;
  /** Automatic Number Identification: the caller's number from the telephony payload. */
  ani?: string;
  /** Agent identifier from the dialler, when the roster is known up front. */
  agent_id?: string;
  agent_name?: string;
  customer_name?: string;
  country_code?: string;
  /**
   * ISO-639-1 language of the call, defaulting to English. The language picks
   * the transcription model: English routes to the fast English checkpoint,
   * anything else to the multilingual one.
   */
  language?: string;
}

/** Internal representation: seconds are easier to compute with than `HH:MM:SS`. */
export interface Segment {
  /** Diarization label before roles are resolved, e.g. `SPEAKER_00`. */
  speaker_id: string;
  start: number;
  end: number;
  text: string;
}

export interface TranscriptionResult {
  segments: Segment[];
  duration_seconds: number;
  language: string;
}

/** Which diarized speaker turned out to be the agent. */
export interface RoleMapping {
  agent_speaker_id: string | null;
  customer_speaker_id: string | null;
  confidence: "high" | "low";
  reasoning: string;
}

export type ProcessingStatus = "queued" | "processing" | "completed" | "failed";

export interface CallJobData {
  call_id: string;
  /** Key in object storage, not a local path — workers may run on another host. */
  audio_key: string;
  metadata: CallMetadata;
}

export interface CallRecord {
  call_id: string;
  status: ProcessingStatus;
  audio_key: string;
  metadata: CallMetadata;
  result?: CallAnalysisResult;
  error?: string;
  queued_at: string;
  started_at?: string;
  completed_at?: string;

  timings?: Record<string, number>;
}
