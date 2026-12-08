import { Router } from "express";
import multer from "multer";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { config } from "@/config";
import { callsController } from "./calls.controller";

// Uploads land on disk rather than occupying the Node heap; the configurable default leaves room while rejecting unexpectedly large inputs.
const upload = multer({
  dest: join(tmpdir(), "call-intelligence-uploads"),
  limits: { fileSize: config.ingestion.maxUploadBytes, files: 1 },
});

export const callsRouter = Router();

/** Submit a recording for processing. Returns 202 with a call id to poll. */
callsRouter.post("/calls", upload.single("audio"), callsController.submit);

/** Recent calls, newest first. */
callsRouter.get("/calls", callsController.list);

/** Search across every transcript. Declared before `/calls/:callId` so that
 *  "search" is not captured as a call id. */
callsRouter.get("/calls/search", callsController.search);

/** Processing status, including a per-stage timing breakdown once complete. */
callsRouter.get("/calls/:callId", callsController.status);

/** The finished analysis payload. */
callsRouter.get("/calls/:callId/result", callsController.result);
