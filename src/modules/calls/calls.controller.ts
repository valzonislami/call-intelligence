import type { NextFunction, Request, Response } from "express";
import { rm } from "node:fs/promises";
import { ValidationError } from "@/common/errors";
import type { CallMetadata } from "@/common/types";
import { callsService } from "./calls.service";
import {
  callIdParamSchema,
  parseMetadata,
  submitCallSchema,
} from "./calls.validator";

export const callsController = {
  async submit(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.file) {
        throw new ValidationError(
          'An audio file is required in the "audio" field',
        );
      }

      const { value, error } = submitCallSchema.validate(
        parseMetadata(req.body?.metadata),
        {
          abortEarly: false,
        },
      );
      if (error) {
        throw new ValidationError(
          "Invalid call metadata",
          error.details.map((d) => d.message),
        );
      }

      const record = await callsService.submit({
        metadata: value as CallMetadata,
        audio: {
          path: req.file.path,
          size: req.file.size,
          originalName: req.file.originalname,
          mimeType: req.file.mimetype,
        },
      });

      // 202: accepted for processing, not yet done.
      res.status(202).json({
        call_id: record.call_id,
        status: record.status,
        queued_at: record.queued_at,
        links: {
          status: `/api/v1/calls/${record.call_id}`,
          result: `/api/v1/calls/${record.call_id}/result`,
        },
      });
    } catch (error) {
      next(error);
    } finally {
      if (req.file?.path)
        await rm(req.file.path, { force: true }).catch(() => {});
    }
  },

  async list(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const limit = Number(req.query.limit ?? 50);
      const offset = Number(req.query.offset ?? 0);
      if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
        throw new ValidationError("limit must be an integer between 1 and 200");
      }
      if (!Number.isInteger(offset) || offset < 0) {
        throw new ValidationError("offset must be a non-negative integer");
      }
      res.json(await callsService.list(limit, offset));
    } catch (error) {
      next(error);
    }
  },

  async search(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json({
        results: await callsService.search(String(req.query.q ?? "")),
      });
    } catch (error) {
      next(error);
    }
  },

  async status(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { value, error } = callIdParamSchema.validate(req.params);
      if (error) throw new ValidationError("Invalid call id");

      const record = await callsService.status(value.callId as string);
      res.json({
        call_id: record.call_id,
        status: record.status,
        queued_at: record.queued_at,
        started_at: record.started_at ?? null,
        completed_at: record.completed_at ?? null,
        timings_ms: record.timings ?? null,
        error: record.error ?? null,
      });
    } catch (error) {
      next(error);
    }
  },

  async result(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { value, error } = callIdParamSchema.validate(req.params);
      if (error) throw new ValidationError("Invalid call id");

      res.json(await callsService.result(value.callId as string));
    } catch (error) {
      next(error);
    }
  },
};
